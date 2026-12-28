import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { db, type Tx } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { getMailer, sendMailSafe } from "@/lib/mail/mailer";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { OWNER_ROLE_KEY } from "@/lib/permissions/roles";
import { limiters } from "@/lib/security/rate-limit";
import {
  CODE_MAX_ATTEMPTS, CODE_MAX_SENDS, CODE_MIN_GAP_MS, CODE_TTL_MS, CONSENT_TEXT, EVENT_LABEL, LEGALOS_PROVIDER, MAX_PDF_BYTES, TOKEN_RE,
  codeMatches, consentTextHash, eventHash, hashCode, hashToken, maskCpf, maskEmail, maskPhone, newCode, newSalt, newToken, normalizeCpf, sha256Hex, typedNameMatches,
  verifyChain, type SignatureEventType,
} from "@/lib/signatures/legalos";
import { FACE_LIVENESS_LABEL, type FaceLiveness } from "@/lib/signatures/face";
import { IDENTITY_KIND_LABEL, OCR_LABEL, identityNotice, identityNoticeHash, identityRetentionDays, type IdentityKind } from "@/lib/signatures/identity";
import { signPdfPades } from "@/lib/signatures/pades";
import { inspectPdf, sealPdf, type CertData, type CertSigner } from "@/lib/signatures/seal";
import { certKey, openBytes, parsePfx, sealBytes } from "@/lib/security/pfx";
import { ocrTools } from "@/lib/ocr/extract";
import { getObjectStream } from "@/lib/storage/local-storage";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { assertCan, type RequestMeta, type TenantContext } from "@/server/context";
import { createLegalosSchema, publicSignSchema } from "@/modules/signatures/legalos-schemas";
import { audit } from "./audit.service";
import { appUrl } from "./auth.service";
import { assertCaseVisible } from "./case.service";
import { classifyFile, loadDocumentChecked, MAX_DOCUMENT_BYTES, sanitizeFileName, storeNewDocument, uploadDocument } from "./document.service";
import { resolveTenantContext } from "./tenant.service";
import { sendSignatureWhatsapp, whatsappSetup, type WhatsappSetup } from "./signature-whatsapp.service";
import { getTransport } from "./whatsapp-transport";

const DAY = 86_400_000;
const sealKey = (requestId: string) => `legalos-signed:${requestId}`;
const CATEGORY: Record<string, string> = { PROCURACAO: "PROCURACAO", CONTRATO: "CONTRATO" };
export const GENERIC_LINK_ERROR = "Este link não é mais válido. Peça um novo ao escritório.";

// ------------------------------------------------------------------ utilidades

async function readAll(stream: ReadableStream<Uint8Array>, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel(); throw new ValidationError("O PDF precisa ter até 8 MB."); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function lockRequest(tx: Tx, requestId: string) {
  await tx.$queryRaw`SELECT id FROM signature_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
}

type EventInput = { organizationId: string; requestId: string; signerId?: string | null; type: SignatureEventType; ip?: string | null; userAgent?: string | null; actorUserId?: string | null; data?: Record<string, unknown> };
/** Acrescenta à trilha (encadeada por hash). Trava o pedido para manter a ordem; o instante é sempre maior que o do evento anterior. */
export async function appendEvent(tx: Tx, e: EventInput, now = new Date()): Promise<void> {
  await lockRequest(tx, e.requestId);
  const last = await tx.signatureEvent.findFirst({ where: { requestId: e.requestId }, orderBy: { at: "desc" }, select: { at: true, hash: true } });
  const at = last && now.getTime() <= last.at.getTime() ? new Date(last.at.getTime() + 1) : now;
  const signerId = e.signerId ?? null;
  const ip = e.ip ?? null;
  const hash = eventHash(last?.hash ?? null, { requestId: e.requestId, signerId, type: e.type, at, ip, data: e.data ?? null });
  await tx.signatureEvent.create({
    data: {
      id: randomUUID(), organizationId: e.organizationId, requestId: e.requestId, signerId, type: e.type, at, ip, userAgent: e.userAgent?.slice(0, 300) ?? null,
      actorUserId: e.actorUserId ?? null, data: (e.data as Prisma.InputJsonValue | undefined) ?? undefined, prevHash: last?.hash ?? null, hash,
    },
  });
}

export const channelLabel = (s: { channel: string; email: string | null; phone: string | null }) => (s.channel === "WHATSAPP" ? `WhatsApp ${maskPhone(s.phone) ?? ""}` : `e-mail ${maskEmail(s.email) ?? ""}`).trim();

// ------------------------------------------------------------------ envio (e-mail / WhatsApp)

type Delivery = { ok: boolean; /** canal que de fato entregou */ via?: "EMAIL" | "WHATSAPP"; /** o WhatsApp falhou e o e-mail assumiu */ fellBack?: boolean; /** motivo da falha do WhatsApp, em português, para o escritório */ reason?: string };

/**
 * Entrega pelo canal do signatário. WhatsApp: modelo aprovado (Meta) ou texto; se falhar e o signatário tiver e-mail cadastrado
 * (e o servidor enviar e-mail de verdade), o e-mail assume. O motivo da falha volta em `reason`.
 */
async function deliver(s: { channel: string; email: string | null; phone: string | null; name: string }, organizationId: string, mail: { subject: string; text: string }, wa: { kind: "link"; vars: { name: string; title: string; url: string } } | { kind: "code"; vars: { code: string } }, text: string): Promise<Delivery> {
  const byMail = async (): Promise<boolean> => {
    if (!s.email) return false;
    return (await sendMailSafe({ to: s.email, subject: mail.subject, text: mail.text, sensitive: true })).delivered;
  };
  if (s.channel !== "WHATSAPP") return { ok: await byMail(), via: "EMAIL" };
  const waId = s.phone ? normalizeWaId(s.phone) : null;
  if (!waId) return { ok: false, reason: "O celular informado não é válido." };
  const r = wa.kind === "link" ? await sendSignatureWhatsapp(organizationId, waId, "link", wa.vars, text) : await sendSignatureWhatsapp(organizationId, waId, "code", wa.vars, text);
  if (r.ok) return { ok: true, via: "WHATSAPP" };
  if (r.failure.fallbackToMail && s.email && getMailer().delivers && (await byMail())) return { ok: true, via: "EMAIL", fellBack: true, reason: r.failure.message };
  return { ok: false, reason: r.failure.message };
}

export async function orgName(organizationId: string): Promise<string> {
  return (await db.organization.findUnique({ where: { id: organizationId }, select: { name: true } }))?.name ?? "LegalOS";
}

const linkUrl = (token: string) => appUrl(`/assinar/${token}`);

async function sendLink(s: { id: string; channel: string; email: string | null; phone: string | null; name: string }, token: string, r: { organizationId: string; title: string; expiresAt: Date | null; message?: string | null }, reissued: boolean): Promise<Delivery> {
  const office = await orgName(r.organizationId);
  const until = r.expiresAt ? ` O link vale até ${r.expiresAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` : "";
  const intro = reissued ? `Este é o novo link para assinar "${r.title}" (o anterior deixou de valer).` : `${office} enviou o documento "${r.title}" para você assinar eletronicamente.`;
  const note = r.message ? `\n\nMensagem do escritório: ${r.message}` : "";
  const url = linkUrl(token);
  const text = `Olá, ${s.name}.\n\n${intro}${note}\n\nAbra o link, leia o documento e confirme com o código de 6 dígitos que será enviado a você:\n${url}\n\n${until.trim()} Não encaminhe este link: ele é pessoal.`;
  return deliver(s, r.organizationId, { subject: `Documento para assinar: ${r.title}`.slice(0, 200), text }, { kind: "link", vars: { name: s.name, title: r.title, url } }, text);
}

// ------------------------------------------------------------------ criação

export type CreatedLegalos = { id: string; caseId: string | null; clientId: string | null; links: { signerId: string; name: string; url: string }[]; sentTo: number; /** avisos para o escritório (ex.: motivo de o WhatsApp não ter entregue) */ notes: string[] };

function parseCreate(raw: unknown) {
  const parsed = createLegalosSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors as Record<string, string[]>;
    const nested = parsed.error.issues.find((i) => i.path[0] === "signers");
    throw new ValidationError(nested?.message ?? Object.values(fields).flat()[0] ?? "Dados inválidos.", fields);
  }
  const data = parsed.data;
  if (data.requireIdentity) {
    const noCpf = data.signers.find((s) => !s.cpf);
    if (noCpf) throw new ValidationError(`Para exigir documento, informe o CPF de ${noCpf.name || "cada signatário"}: conferimos o CPF com o documento.`, { signers: ["Informe o CPF de todos os signatários."] });
    if (!certKey()) throw new ValidationError("A conferência de documento com foto ainda não está liberada. Desmarque essa opção ou fale com o suporte.");
  }
  return data;
}

/** Cria o pedido de assinatura própria a partir de um PDF já em Documentos (`documentId`) ou enviado agora (`file`, guardado antes em Documentos). */
export async function createLegalosRequest(ctx: TenantContext, raw: unknown, file?: { name: string; buffer: Buffer }, now = new Date()): Promise<CreatedLegalos> {
  assertCan(ctx, "documents:write");
  const v = parseCreate(raw);

  let docId: string | null = null;
  let pdf: Buffer;
  let clientId = v.clientId ?? null;
  let caseId = v.caseId ?? null;
  if (v.documentId) {
    const doc = await loadDocumentChecked(ctx, v.documentId);
    if (doc.mimeType !== "application/pdf") throw new ValidationError("Só é possível enviar PDF para assinar.");
    const ver = await db.documentVersion.findFirst({ where: { documentId: doc.id, organizationId: ctx.organizationId, version: doc.currentVersion }, select: { storageKey: true } });
    pdf = await readAll(await getObjectStream(ver?.storageKey ?? doc.storageKey), MAX_PDF_BYTES);
    docId = doc.id;
    caseId = doc.caseId ?? caseId;
    clientId = doc.clientId ?? clientId;
  } else if (file) {
    if (!caseId && !clientId) throw new ValidationError("Escolha o cliente ou o processo.", { clientId: ["Escolha o cliente ou o processo."] });
    if (file.buffer.length === 0 || file.buffer.length > MAX_PDF_BYTES) throw new ValidationError("O PDF precisa ter até 8 MB.");
    if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ValidationError("Envie um arquivo PDF.");
    pdf = file.buffer;
  } else {
    throw new ValidationError("Escolha um documento PDF do LegalOS ou envie um arquivo.", { documentId: ["Escolha o PDF."] });
  }
  if (!caseId && !clientId) throw new ValidationError("Escolha o cliente ou o processo.", { clientId: ["Escolha o cliente ou o processo."] });
  if (v.shareWithPortal && !clientId) throw new ValidationError("Para compartilhar com o portal, escolha o cliente.", { clientId: ["Escolha o cliente."] });
  if (caseId) await assertCaseVisible(ctx, caseId);
  if (clientId) {
    assertCan(ctx, "clients:read");
    if (!(await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");
  }
  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ValidationError("O arquivo não é um PDF válido.");
  try { await inspectPdf(pdf); } catch (e) {
    throw new ValidationError((e as Error).message === "PDF_TOO_MANY_PAGES" ? "O PDF tem páginas demais (máximo 300)." : "Não consegui abrir este PDF (corrompido ou protegido por senha). Gere o arquivo de novo e envie.");
  }
  if (v.signers.some((s) => s.channel === "WHATSAPP")) {
    const setup = await whatsappSetup(ctx.organizationId);
    if (!setup.connected) throw new ValidationError(setup.state === "qr_disconnected" ? "O WhatsApp do escritório (QR-Code) está desconectado. Reconecte em Atendimento → Configurações ou use e-mail para quem vai assinar." : "O WhatsApp do escritório não está conectado. Use e-mail para quem vai assinar.");
  }
  const sha = sha256Hex(pdf);
  if (!docId) {
    const owner = caseId ? { caseId } : { clientId: clientId as string };
    const stored = await uploadDocument(ctx, owner, { name: file?.name ?? "documento.pdf", buffer: pdf }, { category: CATEGORY[v.kind] ?? "OUTROS" });
    docId = stored.id;
  }

  const requestId = randomUUID();
  const expiresAt = new Date(now.getTime() + v.expiresInDays * DAY);
  const tokens = new Map<number, string>(); // posição -> token (só quem pode assinar agora)
  const signerRows = v.signers.map((s, i) => {
    const position = i + 1;
    const issue = !v.sequential || position === 1;
    const token = issue ? newToken() : null;
    if (token) tokens.set(position, token);
    return { id: randomUUID(), position, s, token };
  });
  const first = v.signers[0]!;
  await db.$transaction(async (tx) => {
    await tx.signatureRequest.create({
      data: {
        id: requestId, organizationId: ctx.organizationId, clientId, caseId, title: v.title, kind: v.kind, provider: LEGALOS_PROVIDER, signerName: first.name,
        signerEmail: first.email ?? null, signerPhone: first.phone ?? null, remindAfterHours: v.remindAfterHours, createdById: ctx.userId, sentAt: now,
        documentId: docId, documentSha256: sha, sequential: v.sequential, requireIdentity: v.requireIdentity, expiresAt, shareSealedWithPortal: v.shareWithPortal,
        notes: `Assinatura LegalOS (${v.signers.length} signatário${v.signers.length > 1 ? "s" : ""}${v.sequential ? ", em ordem" : ""}).`,
      },
    });
    for (const r of signerRows) {
      await tx.signatureSigner.create({
        data: {
          id: r.id, organizationId: ctx.organizationId, requestId, position: r.position, name: r.s.name, email: r.s.email ?? null, phone: r.s.phone ?? null, cpf: normalizeCpf(r.s.cpf),
          channel: r.s.channel, tokenHash: r.token ? hashToken(r.token) : null, tokenExpiresAt: r.token ? expiresAt : null,
        },
      });
    }
    await appendEvent(tx, { organizationId: ctx.organizationId, requestId, type: "CREATED", actorUserId: ctx.userId, ip: ctx.meta.ipAddress, userAgent: ctx.meta.userAgent, data: { documentSha256: sha, signers: v.signers.length, sequential: v.sequential, requireIdentity: v.requireIdentity } }, now);
    if (caseId) await tx.caseEvent.create({ data: { organizationId: ctx.organizationId, caseId, source: "AUTOMATIC", kind: "SIGNATURE_SENT", title: `Enviado para assinatura (LegalOS): ${v.title.slice(0, 100)}`, occurredAt: now, createdById: ctx.userId } });
    await audit({ action: "signature.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: requestId, metadata: { provider: LEGALOS_PROVIDER, signers: v.signers.length, sha256: sha, requireIdentity: v.requireIdentity }, meta: ctx.meta }, tx);
  });

  const links: CreatedLegalos["links"] = [];
  let sentTo = 0;
  const notes: string[] = [];
  for (const r of signerRows) {
    if (!r.token) continue;
    const d = await sendLink({ id: r.id, name: r.s.name, channel: r.s.channel, email: r.s.email ?? null, phone: r.s.phone ?? null }, r.token, { organizationId: ctx.organizationId, title: v.title, expiresAt, message: v.message }, false);
    const delivered = d.ok;
    if (d.reason) notes.push(d.fellBack ? `${r.s.name}: o WhatsApp falhou e o link seguiu por e-mail. ${d.reason}` : `${r.s.name}: ${d.reason}`);
    await db.$transaction(async (tx) => {
      await tx.signatureSigner.update({ where: { id: r.id }, data: { linkSentAt: delivered ? new Date() : null } });
      await appendEvent(tx, { organizationId: ctx.organizationId, requestId, signerId: r.id, type: "SENT", actorUserId: ctx.userId, data: { channel: r.s.channel, delivered, ...(d.via ? { via: d.via } : {}), ...(d.fellBack ? { fellBack: true } : {}) } });
    });
    if (delivered) sentTo++; else links.push({ signerId: r.id, name: r.s.name, url: linkUrl(r.token) });
  }
  return { id: requestId, caseId, clientId, links, sentTo, notes };
}

// ------------------------------------------------------------------ ações do escritório

async function mustFindOwn(ctx: TenantContext, id: string) {
  const r = await db.signatureRequest.findFirst({
    where: { id, organizationId: ctx.organizationId, deletedAt: null, provider: LEGALOS_PROVIDER },
    select: { id: true, title: true, status: true, caseId: true, clientId: true, sequential: true, expiresAt: true, remindersCount: true },
  });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  if (r.caseId) await assertCaseVisible(ctx, r.caseId);
  return r;
}

/** Reenvia o link (token novo; o anterior para de valer). Conta como cobrança. Sem `signerId`, reenvia a todos que podem assinar agora. */
/** `via: "WHATSAPP"` manda o link novo pelo WhatsApp do escritório mesmo para quem foi cadastrado com e-mail (precisa de celular válido). O código de verificação segue o canal cadastrado. */
export async function reissueLinks(ctx: TenantContext, requestId: string, signerId?: string, now = new Date(), via?: "WHATSAPP"): Promise<{ sent: number; links: { signerId: string; name: string; url: string }[] }> {
  assertCan(ctx, "documents:write");
  const r = await mustFindOwn(ctx, requestId);
  if (r.status !== "PENDING") throw new ConflictError("Este pedido já foi encerrado.");
  if (r.expiresAt && r.expiresAt <= now) throw new ConflictError("O prazo deste pedido acabou. Crie um novo pedido.");
  const signers = await db.signatureSigner.findMany({ where: { requestId, organizationId: ctx.organizationId, status: "PENDING", ...(signerId ? { id: signerId } : {}) }, orderBy: { position: "asc" } });
  if (signerId && signers.length === 0) throw new NotFoundError("Signatário não encontrado ou já encerrado.");
  const firstPending = (await db.signatureSigner.findFirst({ where: { requestId, organizationId: ctx.organizationId, status: "PENDING" }, orderBy: { position: "asc" }, select: { position: true } }))?.position;
  const eligible = signers.filter((s) => !r.sequential || s.position === firstPending);
  if (eligible.length === 0) throw new ConflictError("Ainda não é a vez deste signatário.");
  if (via === "WHATSAPP") {
    const bad = eligible.find((s) => !s.phone || !normalizeWaId(s.phone));
    if (bad) throw new ValidationError(`${bad.name} não tem um celular válido cadastrado para receber por WhatsApp.`);
    if (!(await whatsappSetup(ctx.organizationId)).connected) throw new ConflictError("O WhatsApp do escritório não está conectado. Veja o passo a passo em Assinaturas.");
  }
  const out: { signerId: string; name: string; url: string }[] = [];
  let sent = 0;
  for (const s of eligible) {
    const token = newToken();
    await db.$transaction(async (tx) => {
      await tx.signatureSigner.update({ where: { id: s.id }, data: { tokenHash: hashToken(token), tokenExpiresAt: r.expiresAt, tokenUsedAt: null, codeHash: null, codeSalt: null, codeExpiresAt: null, codeAttempts: 0, codeSentCount: 0, codeLastSentAt: null } });
      await appendEvent(tx, { organizationId: ctx.organizationId, requestId, signerId: s.id, type: "LINK_REISSUED", actorUserId: ctx.userId, ip: ctx.meta.ipAddress, userAgent: ctx.meta.userAgent }, now);
    });
    const delivered = (await sendLink(via === "WHATSAPP" ? { ...s, channel: "WHATSAPP" } : s, token, { organizationId: ctx.organizationId, title: r.title, expiresAt: r.expiresAt }, true)).ok;
    await db.signatureSigner.update({ where: { id: s.id }, data: { linkSentAt: delivered ? new Date() : null } });
    if (delivered) sent++; else out.push({ signerId: s.id, name: s.name, url: linkUrl(token) });
  }
  await db.signatureRequest.update({ where: { id: requestId }, data: { lastReminderAt: now, remindersCount: { increment: 1 } } });
  await audit({ action: "signature.remind", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: requestId, metadata: { reissued: eligible.length }, meta: ctx.meta });
  return { sent, links: out };
}

/** Encerra o pedido (cancelado ou "foi recusado" informado pelo escritório); revoga todos os links. */
export async function cancelLegalosRequest(ctx: TenantContext, requestId: string, outcome: "CANCELED" | "REFUSED" = "CANCELED", now = new Date()) {
  assertCan(ctx, "documents:write");
  const r = await mustFindOwn(ctx, requestId);
  if (r.status !== "PENDING") throw new ConflictError("Este pedido já foi encerrado.");
  await db.$transaction(async (tx) => {
    const changed = await tx.signatureRequest.updateMany({ where: { id: requestId, status: "PENDING" }, data: { status: outcome, resolvedAt: now } });
    if (changed.count === 0) throw new ConflictError("Este pedido já foi encerrado.");
    await tx.signatureSigner.updateMany({ where: { requestId, status: "PENDING" }, data: { status: "CANCELED" } });
    await appendEvent(tx, { organizationId: ctx.organizationId, requestId, type: outcome === "REFUSED" ? "REFUSED" : "CANCELED", actorUserId: ctx.userId, ip: ctx.meta.ipAddress, userAgent: ctx.meta.userAgent, data: { by: "office" } }, now);
    if (r.caseId) await tx.caseEvent.create({ data: { organizationId: ctx.organizationId, caseId: r.caseId, source: "AUTOMATIC", kind: "SIGNATURE_RESULT", title: `${outcome === "REFUSED" ? "Assinatura recusada" : "Pedido de assinatura cancelado"}: ${r.title.slice(0, 100)}`, occurredAt: now, createdById: ctx.userId } });
    await audit({ action: `signature.${outcome.toLowerCase()}`, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: requestId, meta: ctx.meta }, tx);
  });
}

export type LegalosTrail = { events: { id: string; type: string; label: string; at: Date; signerName: string | null; ip: string | null }[]; chainOk: boolean; signers: { id: string; position: number; name: string; status: string; channel: string; contact: string; signedAt: Date | null }[] };
/** Trilha de evidências para o escritório (inclui IP). */
export async function getLegalosTrail(ctx: TenantContext, requestId: string): Promise<LegalosTrail> {
  assertCan(ctx, "documents:read");
  const r = await mustFindOwn(ctx, requestId);
  const [events, signers] = await Promise.all([
    db.signatureEvent.findMany({ where: { requestId: r.id, organizationId: ctx.organizationId }, orderBy: { at: "asc" } }),
    db.signatureSigner.findMany({ where: { requestId: r.id, organizationId: ctx.organizationId }, orderBy: { position: "asc" } }),
  ]);
  const byId = new Map(signers.map((s) => [s.id, s.name]));
  return {
    chainOk: verifyChain(events),
    events: events.map((e) => ({ id: e.id, type: e.type, label: EVENT_LABEL[e.type as SignatureEventType] ?? e.type, at: e.at, signerName: e.signerId ? byId.get(e.signerId) ?? null : null, ip: e.ip })),
    signers: signers.map((s) => ({ id: s.id, position: s.position, name: s.name, status: s.status, channel: s.channel, contact: channelLabel(s), signedAt: s.signedAt })),
  };
}

// ------------------------------------------------------------------ expiração (rotina)

/** Pedidos pendentes cujo prazo acabou: viram CANCELED + `expiredAt`, links revogados, evento EXPIRED. Idempotente. */
export async function expireDueRequests(now = new Date(), requestId?: string): Promise<number> {
  const due = await db.signatureRequest.findMany({ where: { provider: LEGALOS_PROVIDER, status: "PENDING", deletedAt: null, expiresAt: { lte: now }, signers: { some: { status: "PENDING" } }, ...(requestId ? { id: requestId } : {}) }, select: { id: true, organizationId: true, caseId: true, title: true }, take: 200 });
  let n = 0;
  for (const r of due) {
    const done = await db.$transaction(async (tx) => {
      const changed = await tx.signatureRequest.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: "CANCELED", expiredAt: now, resolvedAt: now } });
      if (changed.count === 0) return false;
      await tx.signatureSigner.updateMany({ where: { requestId: r.id, status: "PENDING" }, data: { status: "EXPIRED" } });
      await appendEvent(tx, { organizationId: r.organizationId, requestId: r.id, type: "EXPIRED" }, now);
      if (r.caseId) await tx.caseEvent.create({ data: { organizationId: r.organizationId, caseId: r.caseId, source: "AUTOMATIC", kind: "SIGNATURE_RESULT", title: `Assinatura expirada sem todos assinarem: ${r.title.slice(0, 100)}`, occurredAt: now } });
      await audit({ action: "signature.expired", organizationId: r.organizationId, userId: null, resourceType: "signature_request", resourceId: r.id }, tx);
      return true;
    });
    if (done) n++;
  }
  return n;
}

// ------------------------------------------------------------------ lado público (signatário)

export type PublicState = "ready" | "invalid" | "expired" | "canceled" | "refused" | "signed" | "completed" | "waiting_turn";
export type PublicView = {
  state: PublicState;
  title?: string;
  office?: string;
  signerName?: string;
  channelHint?: string;
  expiresAt?: Date | null;
  others?: { name: string; signed: boolean }[];
  consentText?: string;
  codeSent?: boolean;
  documentSha256?: string;
  verifyId?: string;
  /** Só quando o pedido exige documento com foto e selfie. */
  identity?: { required: true; submitted: boolean; notice: string; noticeVersion: string; retentionDays: number };
  /** Assinou, mas o escritório ainda não conferiu a identidade. */
  awaitingReview?: boolean;
  /** Este signatário já pode baixar a cópia assinada por este link. */
  copyReady?: boolean;
};

export function findByToken(token: string) {
  if (!TOKEN_RE.test(token)) return Promise.resolve(null);
  return db.signatureSigner.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { request: { select: { id: true, organizationId: true, title: true, status: true, deletedAt: true, provider: true, sequential: true, expiresAt: true, expiredAt: true, documentSha256: true, documentId: true, caseId: true, createdById: true, resolvedAt: true, createdAt: true, clientId: true, kind: true, requireIdentity: true } } },
  });
}
export type Found = NonNullable<Awaited<ReturnType<typeof findByToken>>>;

export async function stateOf(f: Found, now: Date): Promise<PublicState> {
  const r = f.request;
  if (r.deletedAt || r.provider !== LEGALOS_PROVIDER) return "invalid";
  if (f.status === "SIGNED") return r.status === "SIGNED" ? "completed" : "signed";
  if (f.status === "REFUSED") return "refused";
  if (r.status === "SIGNED") return "completed";
  if (r.status === "REFUSED") return "refused";
  if (f.status === "EXPIRED" || r.expiredAt) return "expired";
  if (r.status === "CANCELED" || f.status === "CANCELED") return "canceled";
  if ((r.expiresAt && r.expiresAt <= now) || (f.tokenExpiresAt && f.tokenExpiresAt <= now)) { await expireDueRequests(now, r.id); return "expired"; }
  if (r.sequential) {
    const before = await db.signatureSigner.count({ where: { requestId: r.id, position: { lt: f.position }, status: { not: "SIGNED" } } });
    if (before > 0) return "waiting_turn";
  }
  return "ready";
}

/** Abre a página pública: valida o link, registra "aberto" (no máximo 1x por dia por signatário) e devolve o que a tela precisa. */
export async function openPublicLink(token: string, meta: RequestMeta, now = new Date()): Promise<PublicView> {
  if (!limiters.signaturePublic.check(`ip:${meta.ipAddress ?? "?"}`)) throw new ValidationError("Muitas tentativas. Aguarde um instante e tente de novo.");
  const f = await findByToken(token);
  if (!f) return { state: "invalid" };
  const state = await stateOf(f, now);
  if (state === "invalid") return { state };
  const office = await orgName(f.organizationId);
  const base: PublicView = { state, title: f.request.title, office, signerName: f.name, verifyId: state === "completed" || state === "signed" ? f.request.id : undefined };
  if (state === "signed" && f.request.requireIdentity) base.awaitingReview = (await db.signatureIdentityCheck.count({ where: { signerId: f.id, decision: "APPROVED" } })) === 0;
  if (state === "completed") base.copyReady = Boolean(await findSignedCopy(f, now));
  if (state !== "ready" && state !== "waiting_turn") return base;
  if (state === "ready" && (!f.lastOpenedAt || now.getTime() - f.lastOpenedAt.getTime() > DAY)) {
    await db.$transaction(async (tx) => {
      await tx.signatureSigner.update({ where: { id: f.id }, data: { lastOpenedAt: now } });
      await appendEvent(tx, { organizationId: f.organizationId, requestId: f.requestId, signerId: f.id, type: "OPENED", ip: meta.ipAddress, userAgent: meta.userAgent }, now);
    });
  }
  const others = await db.signatureSigner.findMany({ where: { requestId: f.requestId }, orderBy: { position: "asc" }, select: { name: true, status: true } });
  let identity: PublicView["identity"];
  if (f.request.requireIdentity && state === "ready") {
    const done = await db.signatureIdentityCheck.count({ where: { signerId: f.id, decision: { in: ["PENDING", "APPROVED"] } } });
    const days = identityRetentionDays();
    identity = { required: true, submitted: done > 0, notice: identityNotice(office, days), noticeVersion: identityNoticeHash(office, days).slice(0, 12), retentionDays: days };
  }
  return {
    ...base, identity, expiresAt: f.request.expiresAt, channelHint: channelLabel(f), others: others.map((o) => ({ name: o.name, signed: o.status === "SIGNED" })),
    consentText: CONSENT_TEXT, codeSent: Boolean(f.codeHash && f.codeExpiresAt && f.codeExpiresAt > now), documentSha256: f.request.documentSha256 ?? undefined,
  };
}

/** Bytes do PDF original para exibir ao signatário (só enquanto o link vale). */
export async function publicDocumentBytes(token: string, meta: RequestMeta, now = new Date()): Promise<Buffer | null> {
  if (!limiters.signaturePublic.check(`ip:${meta.ipAddress ?? "?"}`)) return null;
  const f = await findByToken(token);
  if (!f || !f.request.documentId || !f.request.documentSha256) return null;
  const state = await stateOf(f, now);
  if (state === "invalid" || state === "expired" || state === "canceled") return null;
  const ver = await db.documentVersion.findFirst({ where: { documentId: f.request.documentId, organizationId: f.organizationId, sha256: f.request.documentSha256 }, select: { storageKey: true } });
  if (!ver) return null;
  return readAll(await getObjectStream(ver.storageKey), MAX_PDF_BYTES);
}

/** Por quanto tempo, depois de concluído, o link pessoal ainda baixa a cópia assinada. */
export const SIGNED_COPY_DAYS = 30;

/** PDF selado que este signatário pode baixar: só quem assinou, só o documento do próprio pedido e exatamente a versão selada. */
async function findSignedCopy(f: Found, now: Date): Promise<{ storageKey: string; title: string } | null> {
  const r = f.request;
  if (f.status !== "SIGNED" || r.status !== "SIGNED" || r.deletedAt || r.provider !== LEGALOS_PROVIDER) return null;
  if (!r.resolvedAt || now.getTime() - r.resolvedAt.getTime() > SIGNED_COPY_DAYS * DAY) return null;
  const req = await db.signatureRequest.findFirst({ where: { id: r.id, organizationId: f.organizationId }, select: { finalDocumentId: true, finalSha256: true } });
  if (!req?.finalDocumentId || !req.finalSha256) return null;
  const doc = await db.document.findFirst({ where: { id: req.finalDocumentId, organizationId: f.organizationId, deletedAt: null }, select: { id: true } });
  if (!doc) return null;
  const ver = await db.documentVersion.findFirst({ where: { documentId: doc.id, organizationId: f.organizationId, sha256: req.finalSha256 }, select: { storageKey: true } });
  return ver ? { storageKey: ver.storageKey, title: r.title } : null;
}

export async function publicSignedCopy(token: string, meta: RequestMeta, now = new Date()): Promise<{ bytes: Buffer; fileName: string } | null> {
  if (!limiters.signaturePublic.check(`ip:${meta.ipAddress ?? "?"}`)) return null;
  const f = await findByToken(token);
  if (!f) return null;
  const copy = await findSignedCopy(f, now);
  if (!copy) return null;
  return { bytes: await readAll(await getObjectStream(copy.storageKey), MAX_DOCUMENT_BYTES), fileName: sanitizeFileName(`${copy.title} — assinado.pdf`) };
}

/**
 * Depois de selado, manda o PDF assinado a cada signatário pelo canal cadastrado (e-mail com anexo, ou arquivo no WhatsApp).
 * Uma vez por signatário: o evento COPY_SENT é reservado antes do envio. Nunca derruba a selagem.
 * Desligado por padrão (decisão do escritório): sem LEGALOS_SIGNED_COPY_AUTO="1" ninguém recebe nada; cada um baixa a cópia pelo próprio link.
 */
async function sendSignerCopies(requestId: string, organizationId: string, title: string, pdf: Buffer): Promise<void> {
  if (process.env.LEGALOS_SIGNED_COPY_AUTO !== "1") return;
  try {
    const signers = await db.signatureSigner.findMany({ where: { requestId, organizationId, status: "SIGNED" }, orderBy: { position: "asc" } });
    const office = await orgName(organizationId);
    const name = sanitizeFileName(`${title} — assinado.pdf`);
    for (const s of signers) {
      const claimed = await db.$transaction(async (tx) => {
        await lockRequest(tx, requestId);
        if (await tx.signatureEvent.findFirst({ where: { requestId, signerId: s.id, type: "COPY_SENT" }, select: { id: true } })) return false;
        await appendEvent(tx, { organizationId, requestId, signerId: s.id, type: "COPY_SENT", data: { channel: s.channel } });
        return true;
      });
      if (!claimed) continue;
      const text = `Olá, ${s.name}.\n\nO documento "${title}" (${office}) foi assinado por todos. Sua cópia em PDF vai junto desta mensagem. O certificado, no fim do arquivo, mostra como conferir a autenticidade.`;
      const byMail = async () => Boolean(s.email) && (await sendMailSafe({ to: s.email!, subject: `Sua cópia assinada: ${title}`.slice(0, 200), text, sensitive: true, attachments: [{ filename: name, content: pdf, contentType: "application/pdf" }] })).delivered;
      let delivered = false;
      const waId = s.channel === "WHATSAPP" && s.phone ? normalizeWaId(s.phone) : null;
      if (waId) {
        try {
          await (await getTransport(organizationId, undefined, { offChat: true })).sendFile(waId, { kind: "document", buffer: pdf, mime: "application/pdf", name, caption: text });
          delivered = true;
        } catch (e) {
          logger.warn("signature.legalos.copy_failed", { requestId, organizationId, err: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
        }
      }
      if (!delivered) delivered = await byMail();
      await audit({ action: "signature.copy_sent", organizationId, userId: null, resourceType: "signature_request", resourceId: requestId, result: delivered ? "SUCCESS" : "FAILURE", metadata: { signerId: s.id, delivered } });
    }
  } catch (e) {
    logger.warn("signature.legalos.copy_failed", { requestId, organizationId, err: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
  }
}

/** Envia o código de 6 dígitos ao canal cadastrado do signatário. Limites: intervalo mínimo, nº de envios por link e rate limit por IP e por link. */
export async function sendPublicCode(token: string, meta: RequestMeta, now = new Date()): Promise<{ channelHint: string; expiresInMinutes: number }> {
  const ipKey = `ip:${meta.ipAddress ?? "?"}`;
  if (!limiters.signaturePublic.check(ipKey)) throw new ValidationError("Muitas tentativas. Aguarde um instante e tente de novo.");
  const f = await findByToken(token);
  if (!f) throw new ValidationError(GENERIC_LINK_ERROR);
  if (!limiters.signatureCode.check(`tok:${f.id}`)) throw new ValidationError("Você pediu códigos demais. Aguarde alguns minutos.");
  if ((await stateOf(f, now)) !== "ready") throw new ValidationError(GENERIC_LINK_ERROR);
  if (f.codeSentCount >= CODE_MAX_SENDS) throw new ValidationError("Limite de códigos deste link atingido. Peça ao escritório para reenviar o link.");
  if (f.codeLastSentAt && now.getTime() - f.codeLastSentAt.getTime() < CODE_MIN_GAP_MS) throw new ValidationError("Aguarde um minuto para pedir outro código.");
  const code = newCode();
  const salt = newSalt();
  await db.$transaction(async (tx) => {
    await tx.signatureSigner.update({ where: { id: f.id }, data: { codeSalt: salt, codeHash: hashCode(code, salt), codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS), codeAttempts: 0, codeSentCount: { increment: 1 }, codeLastSentAt: now } });
    await appendEvent(tx, { organizationId: f.organizationId, requestId: f.requestId, signerId: f.id, type: "CODE_SENT", ip: meta.ipAddress, userAgent: meta.userAgent, data: { channel: f.channel } }, now);
  });
  const office = await orgName(f.organizationId);
  const text = `Seu código para assinar "${f.request.title}" (${office}): ${code}\n\nEle vale por ${CODE_TTL_MS / 60_000} minutos. Não compartilhe com ninguém.`;
  const d = await deliver(f, f.organizationId, { subject: "Código de verificação para assinar", text }, { kind: "code", vars: { code } }, text);
  if (!d.ok) throw new ValidationError("Não consegui enviar o código agora. Tente de novo em instantes ou peça ao escritório para conferir seu contato.");
  return { channelHint: d.fellBack ? channelLabel({ channel: "EMAIL", email: f.email, phone: null }) : channelLabel(f), expiresInMinutes: CODE_TTL_MS / 60_000 };
}

/** Todos os signatários do pedido têm uma conferência de identidade aprovada. */
export async function allIdentityApproved(tx: Tx, requestId: string): Promise<boolean> {
  const [signers, approved] = await Promise.all([
    tx.signatureSigner.findMany({ where: { requestId }, select: { id: true } }),
    tx.signatureIdentityCheck.findMany({ where: { requestId, decision: "APPROVED" }, select: { signerId: true }, distinct: ["signerId"] }),
  ]);
  return signers.length > 0 && signers.length === approved.length;
}

/** Fecha o pedido (todos assinaram e, quando exigido, todas as identidades foram aprovadas). Chamar dentro da transação, com o pedido travado. */
export async function markCompleted(tx: Tx, r: { organizationId: string; requestId: string; title: string; caseId: string | null }, now: Date, auditMeta?: RequestMeta | TenantContext["meta"]): Promise<void> {
  await tx.signatureRequest.update({ where: { id: r.requestId }, data: { status: "SIGNED", resolvedAt: now } });
  await appendEvent(tx, { organizationId: r.organizationId, requestId: r.requestId, type: "COMPLETED" }, now);
  if (r.caseId) await tx.caseEvent.create({ data: { organizationId: r.organizationId, caseId: r.caseId, source: "AUTOMATIC", kind: "SIGNATURE_RESULT", title: `Assinado por todos (LegalOS): ${r.title.slice(0, 100)}`, occurredAt: now } });
  await audit({ action: "signature.signed", organizationId: r.organizationId, userId: null, resourceType: "signature_request", resourceId: r.requestId, metadata: { provider: LEGALOS_PROVIDER }, meta: auditMeta }, tx);
}

/** Confere o código e assina, tudo em uma transação (trava o pedido). Quando o último assina, sela o PDF. */
export async function signPublic(token: string, raw: unknown, meta: RequestMeta, now = new Date()): Promise<{ completed: boolean; verifyId: string }> {
  const ipKey = `ip:${meta.ipAddress ?? "?"}`;
  if (!limiters.signaturePublic.check(ipKey)) throw new ValidationError("Muitas tentativas. Aguarde um instante e tente de novo.");
  const parsed = publicSignSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const input = parsed.data;
  const f = await findByToken(token);
  if (!f) throw new ValidationError(GENERIC_LINK_ERROR);
  if (!limiters.signatureAttempt.check(`tok:${f.id}`) || !limiters.signatureAttempt.check(ipKey)) throw new ValidationError("Muitas tentativas. Aguarde alguns minutos.");
  if ((await stateOf(f, now)) !== "ready") throw new ValidationError(GENERIC_LINK_ERROR);
  if (!typedNameMatches(input.typedName, f.name)) throw new ValidationError("O nome digitado não confere com o cadastrado. Digite seu nome completo como no documento.");

  type Outcome = { kind: "bad_code"; message: string } | { kind: "stale" } | { kind: "ok"; completed: boolean; nextToken: { signerId: string; token: string } | null };
  const out: Outcome = await db.$transaction(async (tx): Promise<Outcome> => {
    await lockRequest(tx, f.requestId);
    const s = await tx.signatureSigner.findUnique({ where: { id: f.id } });
    const req = await tx.signatureRequest.findUnique({ where: { id: f.requestId }, select: { status: true, sequential: true, title: true, caseId: true, organizationId: true, requireIdentity: true } });
    if (!s || !req || s.status !== "PENDING" || req.status !== "PENDING" || s.tokenUsedAt || s.tokenHash !== hashToken(token)) return { kind: "stale" };
    if (req.sequential && (await tx.signatureSigner.count({ where: { requestId: f.requestId, position: { lt: s.position }, status: { not: "SIGNED" } } })) > 0) return { kind: "stale" };
    if (req.requireIdentity && (await tx.signatureIdentityCheck.count({ where: { signerId: s.id, decision: { in: ["PENDING", "APPROVED"] } } })) === 0) return { kind: "bad_code", message: "Envie a foto do documento e a selfie antes de assinar." };
    if (!s.codeHash || !s.codeSalt || !s.codeExpiresAt || s.codeExpiresAt <= now) return { kind: "bad_code", message: "Peça um código novo: o anterior expirou ou ainda não foi enviado." };
    if (s.codeAttempts >= CODE_MAX_ATTEMPTS) return { kind: "bad_code", message: "Tentativas esgotadas. Peça um código novo." };
    if (!codeMatches(input.code, s.codeSalt, s.codeHash)) {
      const attempts = s.codeAttempts + 1;
      const exhausted = attempts >= CODE_MAX_ATTEMPTS;
      await tx.signatureSigner.update({ where: { id: s.id }, data: { codeAttempts: attempts, ...(exhausted ? { codeHash: null, codeSalt: null, codeExpiresAt: null } : {}) } });
      await appendEvent(tx, { organizationId: s.organizationId, requestId: s.requestId, signerId: s.id, type: "CODE_FAILED", ip: meta.ipAddress, userAgent: meta.userAgent, data: { attempt: attempts } }, now);
      return { kind: "bad_code", message: exhausted ? "Código incorreto. Tentativas esgotadas: peça um código novo." : `Código incorreto. Restam ${CODE_MAX_ATTEMPTS - attempts} tentativa(s).` };
    }
    const verifiedHash = s.codeHash;
    await tx.signatureSigner.update({
      where: { id: s.id },
      data: { status: "SIGNED", signedAt: now, signedIp: meta.ipAddress ?? null, signedUserAgent: meta.userAgent?.slice(0, 300) ?? null, typedName: input.typedName, consentTextHash: consentTextHash(), codeVerifiedAt: now, codeVerifiedHash: verifiedHash, tokenUsedAt: now, codeHash: null, codeSalt: null, codeExpiresAt: null },
    });
    await appendEvent(tx, { organizationId: s.organizationId, requestId: s.requestId, signerId: s.id, type: "CODE_VERIFIED", ip: meta.ipAddress, userAgent: meta.userAgent, data: { channel: s.channel, codeHash: verifiedHash } }, now);
    await appendEvent(tx, { organizationId: s.organizationId, requestId: s.requestId, signerId: s.id, type: "SIGNED", ip: meta.ipAddress, userAgent: meta.userAgent, data: { typedName: input.typedName, consentTextHash: consentTextHash() } }, now);
    const remaining = await tx.signatureSigner.findMany({ where: { requestId: s.requestId, status: "PENDING" }, orderBy: { position: "asc" }, select: { id: true, position: true } });
    if (remaining.length === 0 && (!req.requireIdentity || (await allIdentityApproved(tx, s.requestId)))) {
      await markCompleted(tx, { organizationId: s.organizationId, requestId: s.requestId, title: req.title, caseId: req.caseId }, now, { ipAddress: meta.ipAddress, userAgent: meta.userAgent, correlationId: meta.correlationId });
      return { kind: "ok", completed: true, nextToken: null };
    }
    await audit({ action: "signature.signer_signed", organizationId: s.organizationId, userId: null, resourceType: "signature_request", resourceId: s.requestId, metadata: { signerId: s.id }, meta: { ipAddress: meta.ipAddress, userAgent: meta.userAgent, correlationId: meta.correlationId } }, tx);
    // em ordem: libera o próximo
    let nextToken: { signerId: string; token: string } | null = null;
    const next = req.sequential ? remaining[0] : undefined;
    if (next) {
      const t = newToken();
      const expires = (await tx.signatureRequest.findUnique({ where: { id: s.requestId }, select: { expiresAt: true } }))?.expiresAt ?? null;
      await tx.signatureSigner.update({ where: { id: next.id }, data: { tokenHash: hashToken(t), tokenExpiresAt: expires } });
      nextToken = { signerId: next.id, token: t };
    }
    return { kind: "ok", completed: false, nextToken };
  });
  if (out.kind === "stale") throw new ValidationError(GENERIC_LINK_ERROR);
  if (out.kind === "bad_code") throw new ValidationError(out.message);
  if (out.completed) {
    await trySealRequest(f.requestId, f.organizationId);
  } else if (out.nextToken) {
    const nx = await db.signatureSigner.findUnique({ where: { id: out.nextToken.signerId } });
    if (nx) {
      const delivered = (await sendLink(nx, out.nextToken.token, { organizationId: f.organizationId, title: f.request.title, expiresAt: f.request.expiresAt }, false)).ok;
      await db.$transaction(async (tx) => {
        await tx.signatureSigner.update({ where: { id: nx.id }, data: { linkSentAt: delivered ? new Date() : null } });
        await appendEvent(tx, { organizationId: f.organizationId, requestId: f.requestId, signerId: nx.id, type: "SENT", data: { channel: nx.channel, delivered, turn: true } });
      });
    }
  }
  return { completed: out.completed, verifyId: f.requestId };
}

/** Recusa pelo signatário (o pedido inteiro é encerrado como recusado). */
export async function refusePublic(token: string, reason: string | undefined, meta: RequestMeta, now = new Date()): Promise<void> {
  if (!limiters.signaturePublic.check(`ip:${meta.ipAddress ?? "?"}`)) throw new ValidationError("Muitas tentativas. Aguarde um instante e tente de novo.");
  const f = await findByToken(token);
  if (!f) throw new ValidationError(GENERIC_LINK_ERROR);
  if ((await stateOf(f, now)) !== "ready") throw new ValidationError(GENERIC_LINK_ERROR);
  const why = (reason ?? "").trim().slice(0, 500) || null;
  const ok = await db.$transaction(async (tx) => {
    await lockRequest(tx, f.requestId);
    const changed = await tx.signatureRequest.updateMany({ where: { id: f.requestId, status: "PENDING" }, data: { status: "REFUSED", resolvedAt: now } });
    if (changed.count === 0) return false;
    await tx.signatureSigner.update({ where: { id: f.id }, data: { status: "REFUSED", refusedReason: why } });
    await tx.signatureSigner.updateMany({ where: { requestId: f.requestId, status: "PENDING" }, data: { status: "CANCELED" } });
    await appendEvent(tx, { organizationId: f.organizationId, requestId: f.requestId, signerId: f.id, type: "REFUSED", ip: meta.ipAddress, userAgent: meta.userAgent, data: { reason: why } }, now);
    if (f.request.caseId) await tx.caseEvent.create({ data: { organizationId: f.organizationId, caseId: f.request.caseId, source: "AUTOMATIC", kind: "SIGNATURE_RESULT", title: `Assinatura recusada por ${f.name.slice(0, 60)}: ${f.request.title.slice(0, 80)}`, occurredAt: now } });
    await audit({ action: "signature.refused", organizationId: f.organizationId, userId: null, resourceType: "signature_request", resourceId: f.requestId, meta: { ipAddress: meta.ipAddress, userAgent: meta.userAgent, correlationId: meta.correlationId } }, tx);
    return true;
  });
  if (!ok) throw new ValidationError(GENERIC_LINK_ERROR);
}

// ------------------------------------------------------------------ PDF selado

async function systemContext(organizationId: string, preferUserId: string | null): Promise<TenantContext> {
  const meta = { userAgent: "assinatura-legalos", correlationId: "assinatura-legalos" };
  if (preferUserId) {
    const c = await resolveTenantContext(preferUserId, organizationId, meta);
    if (c?.permissions.has("documents:write")) return c;
  }
  const owner = await db.membership.findFirst({ where: { organizationId, status: "ACTIVE", role: { key: OWNER_ROLE_KEY }, user: { disabledAt: null } }, select: { userId: true }, orderBy: { createdAt: "asc" } });
  const c = owner ? await resolveTenantContext(owner.userId, organizationId, meta) : null;
  if (!c) throw new ValidationError("Não há usuário ativo no escritório para guardar o documento.");
  return c;
}

export type SealResult = { status: "sealed" | "already" | "skipped"; documentId?: string; sha256?: string };

/**
 * Gera o PDF selado (original + certificado) e guarda em Documentos (cliente + processo do pedido).
 * Idempotente: `externalKey` por pedido + conferência de SHA-256; repetir não duplica. `force` refaz mesmo se alguém excluiu o documento.
 */
export async function sealRequest(requestId: string, organizationId: string, opts: { actor?: TenantContext; force?: boolean; allowWithoutIcp?: boolean } = {}): Promise<SealResult> {
  const r = await db.signatureRequest.findFirst({
    where: { id: requestId, organizationId, provider: LEGALOS_PROVIDER, deletedAt: null },
    include: { signers: { orderBy: { position: "asc" } } },
  });
  if (!r || r.status !== "SIGNED" || !r.documentId || !r.documentSha256) return { status: "skipped" };
  const externalKey = sealKey(r.id);
  const existing = await db.document.findUnique({ where: { organizationId_externalKey: { organizationId, externalKey } }, select: { id: true, sha256: true, deletedAt: true } });
  if (existing && !existing.deletedAt) {
    if (r.finalDocumentId !== existing.id) await db.signatureRequest.update({ where: { id: r.id }, data: { finalDocumentId: existing.id, finalSha256: existing.sha256, sealedAt: r.sealedAt ?? new Date() } });
    await shareSealedWithClient(r.id, organizationId, existing.id);
    return { status: "already", documentId: existing.id, sha256: existing.sha256 };
  }
  if (existing && !opts.force) return { status: "skipped" };

  const ctx = opts.actor ?? (await systemContext(organizationId, r.createdById));
  if (opts.actor) assertCan(ctx, "documents:write");
  const ver = await db.documentVersion.findFirst({ where: { documentId: r.documentId, organizationId, sha256: r.documentSha256 }, select: { storageKey: true } });
  if (!ver) throw new ValidationError("Não encontrei o PDF original deste pedido para selar.");
  const original = await readAll(await getObjectStream(ver.storageKey), MAX_PDF_BYTES);
  if (sha256Hex(original) !== r.documentSha256) throw new ValidationError("O PDF original não confere com o hash registrado no pedido.");

  const completedAt = r.resolvedAt ?? new Date();
  const approved = r.requireIdentity
    ? await db.signatureIdentityCheck.findMany({ where: { requestId: r.id, organizationId, decision: "APPROVED" }, include: { files: { orderBy: { createdAt: "asc" } } }, orderBy: { attempt: "desc" } })
    : [];
  const reviewers = new Map((await db.user.findMany({ where: { id: { in: approved.map((a) => a.decidedById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const identityOf = (signerId: string): CertSigner["identity"] => {
    const c = approved.find((a) => a.signerId === signerId);
    if (!c || !c.decidedAt) return null;
    return { ocrLabel: OCR_LABEL[c.ocrStatus] ?? c.ocrStatus, face: c.faceLiveness && c.faceLiveness !== "SKIPPED" ? { livenessLabel: FACE_LIVENESS_LABEL[c.faceLiveness as FaceLiveness] ?? c.faceLiveness, matchScore: c.faceMatchScore } : null, approvedAt: c.decidedAt, reviewerName: c.decidedById ? reviewers.get(c.decidedById) ?? null : null, files: c.files.map((f) => ({ label: IDENTITY_KIND_LABEL[f.kind as IdentityKind] ?? f.kind, sha256: f.sha256 })) };
  };
  const certSigners: CertSigner[] = r.signers.filter((s) => s.status === "SIGNED" && s.signedAt).map((s) => ({
    position: s.position, name: s.name, cpfMasked: maskCpf(s.cpf), channelLabel: channelLabel(s), signedAt: s.signedAt!, ip: s.signedIp, userAgent: s.signedUserAgent,
    typedName: s.typedName, codeHashShort: s.codeVerifiedHash ? s.codeVerifiedHash.slice(0, 24) : null, identity: identityOf(s.id),
  }));
  const org = await orgName(organizationId);
  const certData: CertData = { requestId: r.id, title: r.title, orgName: org, verifyUrl: appUrl(`/verificar/${r.id}`), originalSha256: r.documentSha256, createdAt: r.createdAt, completedAt, consentTextHash: consentTextHash(), signers: certSigners };
  const icp = await loadIcpSetup(organizationId, r.id);
  let sealed: Buffer;
  let icpDone: { subject: string; issuer: string | null; serial: string; timestampTime: Date | null; tsaHost: string | null } | null = null;
  let icpNote: string | null = icp.kind === "off" ? null : icp.kind === "unavailable" ? icp.reason : null;
  if (icp.kind === "ready") {
    try {
      const planned = await sealPdf(original, { ...certData, icp: { subject: icp.subject, issuer: icp.issuer, serial: icp.serial, tsaHost: icp.tsaHost } });
      const signed = await signPdfPades(planned, { pfx: icp.pfx, passphrase: icp.passphrase, reason: "Selo do escritório sobre documento assinado eletronicamente (LegalOS)", name: icp.subject, signingTime: completedAt > new Date() ? new Date() : new Date(), tsa: icp.tsaUrl ? { url: icp.tsaUrl, allowLocal: process.env.SIGNATURE_TSA_ALLOW_LOCAL === "1" } : null });
      sealed = signed.pdf;
      icpDone = { subject: signed.subject, issuer: signed.issuer, serial: signed.serial, timestampTime: signed.timestampTime ?? (signed.timestamped ? new Date() : null), tsaHost: icp.tsaHost };
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).slice(0, 240);
      // automático: falha de selo/carimbo vira nova tentativa da rotina (o escritório configurou o selo e espera por ele); manual: entrega sem o selo e registra
      if (!opts.allowWithoutIcp) throw new ValidationError(`Não consegui aplicar o selo ICP-Brasil ou o carimbo do tempo: ${why}`);
      icpNote = `Selo ICP-Brasil não aplicado: ${why}`;
      sealed = await sealPdf(original, certData);
    }
  } else sealed = await sealPdf(original, certData);
  const sha = createHash("sha256").update(sealed).digest("hex");

  const sameFile = await db.document.findFirst({ where: { organizationId, sha256: sha, deletedAt: null, OR: [...(r.caseId ? [{ caseId: r.caseId }] : []), ...(r.clientId ? [{ clientId: r.clientId }] : [])] }, select: { id: true } });
  let docId: string;
  if (sameFile) docId = sameFile.id;
  else {
    const { name, mime } = classifyFile(sanitizeFileName(`${r.title} — assinado.pdf`), sealed);
    if (existing) await db.document.update({ where: { id: existing.id }, data: { externalKey: null } }); // o anterior foi excluído: libera a chave
    const when = completedAt.toLocaleDateString("pt-BR", { timeZone: ctx.timezone });
    try {
      const doc = await storeNewDocument(ctx, { caseId: r.caseId, clientId: r.clientId }, { name, mime, buffer: sealed }, {
        category: CATEGORY[r.kind] ?? "OUTROS", description: `Assinado eletronicamente pelo LegalOS em ${when} (${r.signers.map((s) => s.name).join(", ")}). Verificação: /verificar/${r.id}`, source: "UPLOAD", templateId: null, externalKey,
      });
      docId = doc.id;
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002") { // outra execução gravou primeiro
        const again = await db.document.findUnique({ where: { organizationId_externalKey: { organizationId, externalKey } }, select: { id: true, sha256: true } });
        if (again) return { status: "already", documentId: again.id, sha256: again.sha256 };
      }
      throw e;
    }
  }
  await db.$transaction(async (tx) => {
    await tx.signatureRequest.update({ where: { id: r.id }, data: { finalDocumentId: docId, finalSha256: sha, sealedAt: new Date(), icpSubject: icpDone?.subject ?? null, icpIssuer: icpDone?.issuer ?? null, icpSerial: icpDone?.serial ?? null, timestampedAt: icpDone?.timestampTime ?? null, tsaHost: icpDone?.timestampTime ? icpDone.tsaHost : null, icpNote } });
    await appendEvent(tx, { organizationId, requestId: r.id, type: "SEALED", data: { documentId: docId, sha256: sha, icp: Boolean(icpDone), timestamped: Boolean(icpDone?.timestampTime) } });
    await audit({ action: "signature.signed_saved", organizationId, userId: opts.actor?.userId ?? null, resourceType: "signature_request", resourceId: r.id, metadata: { documentId: docId, sha256: sha, size: sealed.length }, meta: opts.actor?.meta }, tx);
  });
  await shareSealedWithClient(r.id, organizationId, docId);
  // só em conclusões recentes: selar à mão um pedido antigo não dispara mensagens fora de hora
  if (Date.now() - completedAt.getTime() < 14 * DAY) await sendSignerCopies(r.id, organizationId, r.title, sealed);
  return { status: "sealed", documentId: docId, sha256: sha };
}

/**
 * Opção "compartilhar o PDF selado com o cliente no portal": marca o documento como compartilhado e avisa o cliente (e-mail, senão WhatsApp)
 * com o link do portal (login) e a página de verificação. Idempotente (`sealedNoticeAt`) e nunca derruba a selagem: falha vai para o log/auditoria.
 */
export async function shareSealedWithClient(requestId: string, organizationId: string, documentId: string): Promise<{ shared: boolean; notified: boolean }> {
  try {
    const r = await db.signatureRequest.findFirst({ where: { id: requestId, organizationId, provider: LEGALOS_PROVIDER, deletedAt: null }, select: { id: true, title: true, clientId: true, shareSealedWithPortal: true, sealedNoticeAt: true, createdById: true } });
    if (!r || !r.shareSealedWithPortal || !r.clientId) return { shared: false, notified: false };
    const doc = await db.document.findFirst({ where: { id: documentId, organizationId, deletedAt: null }, select: { id: true, caseId: true, clientId: true, sharedWithPortal: true } });
    if (!doc || (doc.clientId !== r.clientId && !doc.caseId)) return { shared: false, notified: false };
    if (!doc.sharedWithPortal) {
      await db.$transaction(async (tx) => {
        await tx.document.updateMany({ where: { id: doc.id, organizationId }, data: { sharedWithPortal: true, sharedAt: new Date() } });
        await audit({ action: "portal.document_share", organizationId, userId: null, resourceType: "document", resourceId: doc.id, metadata: { via: "signature", requestId }, }, tx);
      });
    }
    if (r.sealedNoticeAt) return { shared: true, notified: false };
    // reserva o aviso antes de enviar: duas execuções simultâneas não avisam duas vezes
    const claim = await db.signatureRequest.updateMany({ where: { id: r.id, sealedNoticeAt: null }, data: { sealedNoticeAt: new Date() } });
    if (claim.count === 0) return { shared: true, notified: false };
    const client = await db.client.findFirst({ where: { id: r.clientId, organizationId, deletedAt: null }, select: { name: true, email: true, phone: true } });
    if (!client) return { shared: true, notified: false };
    const office = await orgName(organizationId);
    const text = `Olá, ${client.name}.\n\nO documento "${r.title}" foi assinado por todos. O PDF assinado já está disponível, com segurança, no seu portal do cliente em ${office} (entre com seu login): ${appUrl("/portal")}\n\nPara conferir a autenticidade do documento: ${appUrl(`/verificar/${r.id}`)}\n\nSe ainda não tem acesso ao portal, peça ao escritório.`;
    const channel = client.email ? "EMAIL" : client.phone ? "WHATSAPP" : null;
    // Aviso em texto simples (não usa os modelos de link/código da Meta, que têm outro significado): e-mail, ou texto no WhatsApp.
    let delivered = false;
    if (channel === "EMAIL" && client.email) {
      delivered = (await sendMailSafe({ to: client.email, subject: `Documento assinado: ${r.title}`.slice(0, 200), text, sensitive: true })).delivered;
    } else if (channel === "WHATSAPP" && client.phone) {
      const waId = normalizeWaId(client.phone);
      if (waId) {
        try { await (await getTransport(organizationId, undefined, { offChat: true })).sendText(waId, text); delivered = true; } catch (e) {
          logger.warn("signature.legalos.client_notice_failed", { requestId, organizationId, err: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
        }
      }
    }
    await audit({ action: "signature.client_notified", organizationId, userId: null, resourceType: "signature_request", resourceId: r.id, result: delivered ? "SUCCESS" : "FAILURE", metadata: { channel, delivered } });
    return { shared: true, notified: delivered };
  } catch (e) {
    logger.warn("signature.legalos.share_failed", { requestId, organizationId, err: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    return { shared: false, notified: false };
  }
}

/** Nunca derruba quem chamou: a falha vai para o log e a rotina tenta de novo. */
export async function trySealRequest(requestId: string, organizationId: string): Promise<SealResult | null> {
  try { return await sealRequest(requestId, organizationId); } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    logger.warn("signature.legalos.seal_failed", { requestId, organizationId, err: message });
    await audit({ action: "signature.signed_save_failed", organizationId, userId: null, resourceType: "signature_request", resourceId: requestId, result: "FAILURE", metadata: { error: message } }).catch(() => undefined);
    return null;
  }
}

/** Botão "Gerar PDF selado": tenta de novo (ou pela primeira vez) com o usuário logado. */
export async function sealRequestNow(ctx: TenantContext, requestId: string): Promise<SealResult> {
  assertCan(ctx, "documents:write");
  await mustFindOwn(ctx, requestId);
  return sealRequest(requestId, ctx.organizationId, { actor: ctx, force: true, allowWithoutIcp: true });
}

/** Rotina: expira o que venceu e refaz selagens que falharam (assinados nos últimos 14 dias sem PDF selado). */
export async function runLegalosMaintenance(now = new Date()): Promise<{ expired: number; sealed: number; identityPurged: number }> {
  const expired = await expireDueRequests(now);
  const identityPurged = await import("./signature-identity.service").then((m) => m.purgeExpiredIdentity(now)).catch((e) => { logger.warn("signature.identity.purge_failed", { err: e instanceof Error ? e.message : String(e) }); return 0; });
  const rows = await db.signatureRequest.findMany({ where: { provider: LEGALOS_PROVIDER, status: "SIGNED", deletedAt: null, finalDocumentId: null, resolvedAt: { gte: new Date(now.getTime() - 14 * DAY) } }, select: { id: true, organizationId: true }, take: 25, orderBy: { resolvedAt: "desc" } });
  let sealed = 0;
  for (const x of rows) if ((await trySealRequest(x.id, x.organizationId))?.status === "sealed") sealed++;
  return { expired, sealed, identityPurged };
}

// ------------------------------------------------------------------ verificação pública

export type PublicVerification = {
  id: string; title: string; office: string; status: "PENDING" | "SIGNED" | "REFUSED" | "CANCELED" | "EXPIRED";
  originalSha256: string | null; finalSha256: string | null; sealed: boolean; icp: { subject: string; issuer: string | null; serial: string; timestampedAt: Date | null; tsaHost: string | null } | null; chainOk: boolean; createdAt: Date; resolvedAt: Date | null;
  signers: { position: number; name: string; status: string; cpf: string | null; contact: string; signedAt: Date | null }[];
  events: { type: string; label: string; at: Date }[];
};

/** Dados mínimos e mascarados para a página pública de verificação (sem IP, sem user-agent, sem e-mail/CPF completos). */
export async function getPublicVerification(id: string, meta: RequestMeta): Promise<PublicVerification | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (!limiters.signaturePublic.check(`ip:${meta.ipAddress ?? "?"}`)) return null;
  const r = await db.signatureRequest.findFirst({ where: { id, provider: LEGALOS_PROVIDER, deletedAt: null }, include: { signers: { orderBy: { position: "asc" } }, events: { orderBy: { at: "asc" } } } });
  if (!r) return null;
  return {
    id: r.id, title: r.title, office: await orgName(r.organizationId), status: r.expiredAt ? "EXPIRED" : r.status, originalSha256: r.documentSha256, finalSha256: r.finalSha256, sealed: Boolean(r.finalSha256), icp: r.icpSubject ? { subject: r.icpSubject, issuer: r.icpIssuer, serial: r.icpSerial ?? "", timestampedAt: r.timestampedAt, tsaHost: r.tsaHost } : null, chainOk: verifyChain(r.events),
    createdAt: r.createdAt, resolvedAt: r.resolvedAt,
    signers: r.signers.map((s) => ({ position: s.position, name: s.name, status: s.status, cpf: maskCpf(s.cpf), contact: s.channel === "WHATSAPP" ? `WhatsApp ${maskPhone(s.phone) ?? ""}`.trim() : `e-mail ${maskEmail(s.email) ?? ""}`.trim(), signedAt: s.signedAt })),
    events: r.events.filter((e) => !["OPENED", "COPY_SENT", "CODE_SENT", "CODE_FAILED", "IDENTITY_SUBMITTED", "IDENTITY_REJECTED", "IDENTITY_PURGED"].includes(e.type)).map((e) => ({ type: e.type, label: EVENT_LABEL[e.type as SignatureEventType] ?? e.type, at: e.at })),
  };
}

/** O que o escritório consegue usar para entregar link e código: e-mail de verdade (SMTP) e/ou WhatsApp conectado (com a situação dos modelos da Meta), mais o necessário para a verificação de identidade. */
export async function legalosCapabilities(ctx: TenantContext): Promise<{ mailDelivers: boolean; whatsapp: boolean; setup: WhatsappSetup; identityVault: boolean; ocr: boolean; retentionDays: number }> {
  assertCan(ctx, "documents:read");
  const setup = await whatsappSetup(ctx.organizationId);
  return { mailDelivers: getMailer().delivers, whatsapp: setup.connected, setup, identityVault: Boolean(certKey()), ocr: (await ocrTools()).tesseract, retentionDays: identityRetentionDays() };
}

// ------------------------------------------------------------------ selo ICP-Brasil e carimbo do tempo

type IcpSetup =
  | { kind: "off" }
  | { kind: "unavailable"; reason: string }
  | { kind: "ready"; pfx: Buffer; passphrase: string; subject: string; issuer: string | null; serial: string; tsaUrl: string | null; tsaHost: string | null };

/** Abre o A1 escolhido para este escritório SOMENTE em memória e registra o uso do certificado. */
async function loadIcpSetup(organizationId: string, requestId: string): Promise<IcpSetup> {
  const st = await db.signatureSettings.findUnique({ where: { organizationId } });
  if (!st?.sealCertificateId) return { kind: "off" };
  const key = certKey();
  if (!key) return { kind: "unavailable", reason: "O cofre de certificados não está configurado (falta CERT_ENCRYPTION_KEY)." };
  const c = await db.certificate.findFirst({ where: { id: st.sealCertificateId, organizationId } });
  if (!c || c.revokedAt) return { kind: "unavailable", reason: "O certificado escolhido para o selo foi revogado ou removido." };
  if (c.notAfter <= new Date()) return { kind: "unavailable", reason: "O certificado escolhido para o selo está vencido." };
  await db.$transaction([
    db.certificateUsage.create({ data: { organizationId, certificateId: c.id, userId: st.updatedById ?? c.ownerUserId, purpose: "Selo ICP-Brasil em documento assinado (LegalOS)", caseId: null } }),
    db.certificate.update({ where: { id: c.id }, data: { lastUsedAt: new Date() } }),
  ]);
  await audit({ action: "certificate.use", organizationId, userId: null, resourceType: "certificate", resourceId: c.id, metadata: { purpose: "signature_seal", requestId } });
  const tsaUrl = st.tsaEnabled && st.tsaUrl ? st.tsaUrl : null;
  return { kind: "ready", pfx: openBytes(c.pfxEnc, key), passphrase: openBytes(c.passEnc, key).toString("utf8"), subject: c.subjectCn, issuer: c.issuerCn, serial: c.serialNumber, tsaUrl, tsaHost: tsaUrl ? new URL(tsaUrl).host : null };
}

const sealSettingsSchema = z.object({
  certificateId: z.string().uuid().nullable(),
  tsaEnabled: z.boolean(),
  tsaUrl: z.string().trim().max(500).nullable().optional(),
});
export type SealSettingsView = { certificateId: string | null; tsaEnabled: boolean; tsaUrl: string | null; certificates: { id: string; label: string; subjectCn: string; notAfter: Date }[]; vault: boolean };

/**
 * Quem administra o selo ICP. Confere as permissões direto no perfil (`ctx.permissions`), sem o filtro `can()`: com o módulo judicial retirado,
 * `can()` nega toda permissão `certificates:*`, e o selo é um uso próprio do cofre, separado do judicial.
 */
export const canAdminSeal = (ctx: TenantContext): boolean => ctx.permissions.has("certificates:manage") && ctx.permissions.has("certificates:sign");
function assertSealAdmin(ctx: TenantContext) {
  if (!canAdminSeal(ctx)) throw new ForbiddenError();
}
function cleanTsaUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ValidationError("Endereço do carimbo do tempo inválido.", { tsaUrl: ["Endereço inválido."] }); }
  const allowLocal = process.env.SIGNATURE_TSA_ALLOW_LOCAL === "1";
  if (u.username || u.password) throw new ValidationError("O endereço não pode ter usuário e senha.");
  if (!allowLocal && u.protocol !== "https:") throw new ValidationError("O endereço do carimbo do tempo deve começar com https://", { tsaUrl: ["Use https://"] });
  if (!allowLocal && /^(localhost|127\.|\[?::1\]?$|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname)) throw new ValidationError("O endereço do carimbo do tempo não pode apontar para rede interna.", { tsaUrl: ["Rede interna não permitida."] });
  return u.toString().slice(0, 500);
}

export async function getSealSettings(ctx: TenantContext): Promise<SealSettingsView> {
  assertSealAdmin(ctx);
  const [st, certs] = await Promise.all([
    db.signatureSettings.findUnique({ where: { organizationId: ctx.organizationId } }),
    db.certificate.findMany({ where: { organizationId: ctx.organizationId, revokedAt: null, notAfter: { gt: new Date() } }, orderBy: { label: "asc" }, select: { id: true, label: true, subjectCn: true, notAfter: true } }),
  ]);
  return { certificateId: st?.sealCertificateId ?? null, tsaEnabled: st?.tsaEnabled ?? false, tsaUrl: st?.tsaUrl ?? null, certificates: certs, vault: certKey() !== null };
}

/** Escolher o certificado aqui AUTORIZA o sistema a usá-lo (só para este selo, em segundo plano). Por isso exige poder de gerenciar e de assinar com certificados. */
export async function saveSealSettings(ctx: TenantContext, raw: unknown) {
  assertSealAdmin(ctx);
  const parsed = sealSettingsSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError("Dados inválidos.");
  const v = parsed.data;
  if (v.certificateId) {
    if (!certKey()) throw new ValidationError("O cofre de certificados não está configurado neste servidor (CERT_ENCRYPTION_KEY).");
    const c = await db.certificate.findFirst({ where: { id: v.certificateId, organizationId: ctx.organizationId, revokedAt: null, notAfter: { gt: new Date() } }, select: { id: true } });
    if (!c) throw new NotFoundError("Certificado não encontrado, revogado ou vencido.");
  }
  const tsaUrl = v.tsaEnabled ? (v.tsaUrl ? cleanTsaUrl(v.tsaUrl) : (() => { throw new ValidationError("Informe o endereço do servidor de carimbo do tempo.", { tsaUrl: ["Informe o endereço."] }); })()) : v.tsaUrl ? cleanTsaUrl(v.tsaUrl) : null;
  if (v.tsaEnabled && !v.certificateId) throw new ValidationError("O carimbo do tempo acompanha o selo ICP-Brasil: escolha o certificado.");
  await db.signatureSettings.upsert({
    where: { organizationId: ctx.organizationId },
    create: { organizationId: ctx.organizationId, sealCertificateId: v.certificateId, tsaEnabled: v.tsaEnabled, tsaUrl, updatedById: ctx.userId },
    update: { sealCertificateId: v.certificateId, tsaEnabled: v.tsaEnabled, tsaUrl, updatedById: ctx.userId },
  });
  await audit({ action: "signature.seal_settings", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_settings", resourceId: ctx.organizationId, metadata: { certificateId: v.certificateId, tsaEnabled: v.tsaEnabled, tsaHost: tsaUrl ? new URL(tsaUrl).host : null }, meta: ctx.meta });
}

const MAX_PFX_BYTES = 100 * 1024;

/**
 * Envio do certificado A1 do escritório para o selo ICP-Brasil (o módulo judicial de certificados foi removido; este é o único caminho).
 * Mesmo cuidado do cofre: cifrado com CERT_ENCRYPTION_KEY, exige verificação em duas etapas, poder de gerenciar e de assinar com certificados, e fica na auditoria.
 * Entra como "somente consulta" (não serve para nenhum outro uso além do selo, que é autorizado ao escolhê-lo nas configurações).
 */
export async function uploadSealCertificate(ctx: TenantContext, input: { file: Buffer; password: string; label: string }): Promise<{ id: string; label: string }> {
  assertSealAdmin(ctx);
  const key = certKey();
  if (!key) throw new ConflictError("O cofre de certificados não está configurado neste servidor (falta CERT_ENCRYPTION_KEY).");
  const mfa = await db.userMfa.findUnique({ where: { userId: ctx.userId }, select: { enabledAt: true } });
  if (!mfa?.enabledAt) throw new ConflictError("Ative a verificação em duas etapas em Minha conta para enviar um certificado digital.");
  if (!limiters.signatureSettings.check(`cert:${ctx.userId}`)) throw new ValidationError("Muitas tentativas. Aguarde alguns minutos e tente de novo.");
  const label = input.label.trim();
  if (!label || label.length > 120) throw new ValidationError("Informe um nome de até 120 caracteres.", { label: ["Nome obrigatório (até 120 caracteres)."] });
  if (!input.password) throw new ValidationError("Informe a senha do certificado.", { password: ["Senha obrigatória."] });
  if (input.file.length === 0 || input.file.length > MAX_PFX_BYTES) throw new ValidationError("Arquivo inválido (máximo de 100 KB). Use o certificado A1 em .pfx ou .p12.", { file: ["Arquivo inválido."] });
  let info: ReturnType<typeof parsePfx>;
  try { info = parsePfx(input.file, input.password); } catch { throw new ValidationError("Não consegui abrir o certificado. Confira a senha e se é um A1 em .pfx ou .p12.", { password: ["Senha incorreta ou arquivo inválido."] }); }
  const now = new Date();
  if (info.notAfter <= now) throw new ValidationError("Este certificado já está vencido.", { file: ["Certificado vencido."] });
  if (info.notBefore > now) throw new ValidationError("Este certificado ainda não é válido (data de início no futuro).", { file: ["Certificado ainda não vigente."] });
  try {
    const c = await db.certificate.create({
      data: {
        organizationId: ctx.organizationId, consultationOnly: true, ownerUserId: ctx.userId, label, subjectCn: info.subjectCn, documentHint: info.documentHint, issuerCn: info.issuerCn, serialNumber: info.serialNumber,
        fingerprintSha256: info.fingerprintSha256, notBefore: info.notBefore, notAfter: info.notAfter, pfxEnc: sealBytes(input.file, key), passEnc: sealBytes(Buffer.from(input.password, "utf8"), key), createdById: ctx.userId,
      },
      select: { id: true },
    });
    await audit({ action: "certificate.upload", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: c.id, metadata: { purpose: "signature_seal", fingerprint: info.fingerprintSha256.slice(0, 16) }, meta: ctx.meta });
    return { id: c.id, label };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new ConflictError("Este certificado já está cadastrado neste escritório.");
    throw err;
  }
}

/** Remove um certificado enviado: apaga o arquivo e a senha cifrados (irreversível) e, se ele era o do selo, desliga o selo. */
export async function removeSealCertificate(ctx: TenantContext, id: string): Promise<void> {
  assertSealAdmin(ctx);
  const mfa = await db.userMfa.findUnique({ where: { userId: ctx.userId }, select: { enabledAt: true } });
  if (!mfa?.enabledAt) throw new ConflictError("Ative a verificação em duas etapas em Minha conta para remover um certificado digital.");
  const res = await db.certificate.updateMany({ where: { id, organizationId: ctx.organizationId, revokedAt: null }, data: { revokedAt: new Date(), revokedById: ctx.userId, pfxEnc: "", passEnc: "" } });
  if (res.count !== 1) throw new NotFoundError("Certificado não encontrado ou já removido.");
  await db.signatureSettings.updateMany({ where: { organizationId: ctx.organizationId, sealCertificateId: id }, data: { sealCertificateId: null, tsaEnabled: false, updatedById: ctx.userId } });
  await audit({ action: "certificate.revoke", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "certificate", resourceId: id, metadata: { purpose: "signature_seal" }, meta: ctx.meta });
}

/** "Testar": assina um PDF de exemplo com o certificado e o carimbo configurados, sem guardar nada. */
export async function testSealSettings(ctx: TenantContext): Promise<{ subject: string; issuer: string | null; timestamped: boolean; timestampTime: Date | null }> {
  assertSealAdmin(ctx);
  const icp = await loadIcpSetup(ctx.organizationId, "teste");
  if (icp.kind === "off") throw new ValidationError("Escolha o certificado e salve antes de testar.");
  if (icp.kind === "unavailable") throw new ValidationError(icp.reason);
  const { PDFDocument } = await import("pdf-lib");
  const d = await PDFDocument.create();
  d.addPage([300, 200]).drawText("Teste de selo LegalOS");
  try {
    const r = await signPdfPades(Buffer.from(await d.save({ useObjectStreams: false })), { pfx: icp.pfx, passphrase: icp.passphrase, reason: "Teste", name: icp.subject, signingTime: new Date(), tsa: icp.tsaUrl ? { url: icp.tsaUrl, allowLocal: process.env.SIGNATURE_TSA_ALLOW_LOCAL === "1" } : null });
    await audit({ action: "signature.seal_test", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_settings", resourceId: ctx.organizationId, metadata: { timestamped: r.timestamped }, meta: ctx.meta });
    return { subject: r.subject, issuer: r.issuer, timestamped: r.timestamped, timestampTime: r.timestampTime };
  } catch (e) {
    throw new ValidationError(`O teste falhou: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
  }
}
