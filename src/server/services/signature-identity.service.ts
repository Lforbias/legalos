import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { extractText } from "@/lib/ocr/extract";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { certKey, openBytes, sealBytes } from "@/lib/security/pfx";
import { limiters } from "@/lib/security/rate-limit";
import {
  DECISION_LABEL, IDENTITY_KINDS, IDENTITY_KIND_LABEL, MAX_IDENTITY_ATTEMPTS, OCR_LABEL, evaluateOcr, identityNoticeHash, identityRetentionDays, imageProblem, retainUntilFor,
  type IdentityKind, type OcrVerdict,
} from "@/lib/signatures/identity";
import { FACE_ENGINE, type FaceReport } from "@/lib/signatures/face";
import { LEGALOS_PROVIDER, hashToken, maskCpf, sha256Hex } from "@/lib/signatures/legalos";
import { deleteObject, getObjectStream, putObject } from "@/lib/storage/local-storage";
import { assertCan, type RequestMeta, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible } from "./case.service";
import { GENERIC_LINK_ERROR, allIdentityApproved, appendEvent, findByToken, lockRequest, markCompleted, orgName, reissueLinks, stateOf, trySealRequest } from "./signature-legalos.service";

/**
 * Verificação de identidade (opcional) da assinatura própria.
 * O que prova: quem tinha o link e o código também enviou fotos de um documento cujo texto (lido por OCR no próprio servidor) traz o CPF e o nome cadastrados,
 * e uma pessoa do escritório olhou o documento e a selfie e aprovou. O que NÃO prova: que o documento é autêntico (não detecta falsificação) nem que o rosto
 * da selfie é o do documento: a prova de vida e a semelhança de rosto vêm do aparelho do signatário e são só indício; é a pessoa do escritório quem compara e decide.
 */

const OCR_MAX_CONCURRENT = 2;
const OCR_MAX_QUEUE = 8;
let ocrActive = 0;
const ocrWaiters: (() => void)[] = [];

/** OCR consome CPU: no máximo 2 ao mesmo tempo, com fila curta; fila cheia = pedir para tentar de novo. */
async function withOcrSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (ocrActive >= OCR_MAX_CONCURRENT) {
    if (ocrWaiters.length >= OCR_MAX_QUEUE) throw new ValidationError("O sistema está ocupado lendo outros documentos. Tente de novo em um minuto.");
    await new Promise<void>((resolve) => ocrWaiters.push(resolve));
  } else ocrActive++;
  try { return await fn(); } finally {
    const next = ocrWaiters.shift();
    if (next) next(); // passa a vaga adiante (ocrActive continua contando)
    else ocrActive--;
  }
}

const storageKeyOf = (organizationId: string, fileId: string) => `${organizationId}/${fileId}`;

async function readStream(stream: ReadableStream<Uint8Array>, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel(); throw new Error("arquivo grande demais"); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// ------------------------------------------------------------------ lado público: envio

export type IdentityUpload = { accepted: boolean; files: { kind: string; buffer: Buffer }[]; face?: FaceReport | null };

/** Recebe documento (frente, verso opcional) e selfie, confere tipo/tamanho, lê o documento por OCR, cifra e guarda. Não revela ao signatário o resultado do OCR. */
export async function submitIdentity(token: string, input: IdentityUpload, meta: RequestMeta, now = new Date()): Promise<{ submitted: true }> {
  const ipKey = `ip:${meta.ipAddress ?? "?"}`;
  if (!limiters.signaturePublic.check(ipKey)) throw new ValidationError("Muitas tentativas. Aguarde um instante e tente de novo.");
  const f = await findByToken(token);
  if (!f) throw new ValidationError(GENERIC_LINK_ERROR);
  if (!f.request.requireIdentity) throw new ValidationError("Este pedido não pede documento com foto.");
  if ((await stateOf(f, now)) !== "ready") throw new ValidationError(GENERIC_LINK_ERROR);
  if (!input.accepted) throw new ValidationError("Marque que leu o aviso sobre o uso das imagens para continuar.");
  const key = certKey();
  if (!key) throw new ValidationError("A verificação de identidade não está disponível neste servidor. Avise o escritório.");

  const byKind = new Map<IdentityKind, Buffer>();
  for (const file of input.files) {
    if (!(IDENTITY_KINDS as readonly string[]).includes(file.kind) || byKind.has(file.kind as IdentityKind)) throw new ValidationError("Envio inválido.");
    byKind.set(file.kind as IdentityKind, file.buffer);
  }
  if (!byKind.has("FRONT")) throw new ValidationError("Envie a foto da frente do documento.");
  if (!byKind.has("SELFIE")) throw new ValidationError("Envie a selfie.");
  const prepared: { id: string; kind: IdentityKind; buffer: Buffer; mime: string; ext: string; sha256: string }[] = [];
  for (const kind of IDENTITY_KINDS) {
    const buffer = byKind.get(kind);
    if (!buffer) continue;
    const r = imageProblem(buffer, IDENTITY_KIND_LABEL[kind]);
    if (!r.image) throw new ValidationError(r.message ?? "Imagem inválida.");
    prepared.push({ id: randomUUID(), kind, buffer, mime: r.image.mime, ext: r.image.ext, sha256: sha256Hex(buffer) });
  }
  if ((await db.signatureIdentityCheck.count({ where: { signerId: f.id } })) >= MAX_IDENTITY_ATTEMPTS) throw new ValidationError("Limite de envios atingido. Fale com o escritório.");

  // Só envios válidos gastam a cota (por link e por IP): é o OCR e o armazenamento que custam. Os inválidos já cabem no limite geral por IP.
  if (!limiters.signatureIdentity.check(`tok:${f.id}`) || !limiters.signatureIdentityIp.check(ipKey)) throw new ValidationError("Muitos envios. Aguarde alguns minutos e tente de novo.");

  // OCR do documento (frente + verso). A selfie não é lida: quem confere é uma pessoa.
  const verdict: OcrVerdict & { method: string | null } = await (async () => {
    try {
      const parts: { status: string; text: string; method: string | null }[] = [];
      for (const p of prepared.filter((x) => x.kind !== "SELFIE")) parts.push(await withOcrSlot(() => extractText(p.buffer, p.ext)));
      const usable = parts.filter((x) => x.status === "EXTRACTED");
      const text = usable.map((x) => x.text).join("\n");
      const status = usable.length > 0 ? "EXTRACTED" : parts.some((x) => x.status === "UNAVAILABLE") ? "UNAVAILABLE" : parts.some((x) => x.status === "EMPTY") ? "EMPTY" : "FAILED";
      return { ...evaluateOcr({ status, text }, { name: f.name, cpf: f.cpf }), method: usable[0]?.method ?? null };
    } catch (e) {
      if (e instanceof ValidationError) throw e;
      logger.warn("signature.identity.ocr_failed", { err: e instanceof Error ? e.message : String(e) });
      return { ...evaluateOcr(null, { name: f.name, cpf: f.cpf }), method: null };
    }
  })();

  // Selfie guiada: leitura feita no aparelho de quem assina (indício). Aqui só validamos o formato e guardamos; quem decide é a pessoa do escritório.
  const face = input.face ?? null;
  const faceData = face
    ? { faceLiveness: face.liveness, faceChallenges: face.challenges.join(",") || null, faceRealScore: face.realScore, faceLiveScore: face.liveScore, faceMatchScore: face.matchScore, faceEngine: (face.engine || FACE_ENGINE).slice(0, 40) }
    : { faceLiveness: "SKIPPED" as const };

  const office = await orgName(f.organizationId);
  const days = identityRetentionDays();
  const noticeHash = identityNoticeHash(office, days);
  const written: string[] = [];
  try {
    for (const p of prepared) {
      const k = storageKeyOf(f.organizationId, p.id);
      await putObject(k, Buffer.from(sealBytes(p.buffer, key), "utf8"));
      written.push(k);
    }
    const superseded: string[] = await db.$transaction(async (tx) => {
      await lockRequest(tx, f.requestId);
      const s = await tx.signatureSigner.findUnique({ where: { id: f.id }, select: { status: true, tokenHash: true } });
      const req = await tx.signatureRequest.findUnique({ where: { id: f.requestId }, select: { status: true } });
      if (!s || !req || s.status !== "PENDING" || req.status !== "PENDING" || s.tokenHash !== hashToken(token)) throw new ValidationError(GENERIC_LINK_ERROR);
      const previous = await tx.signatureIdentityCheck.findMany({ where: { signerId: f.id }, orderBy: { attempt: "desc" }, include: { files: true } });
      const old: string[] = [];
      for (const c of previous.filter((x) => x.decision === "PENDING")) {
        await tx.signatureIdentityCheck.update({ where: { id: c.id }, data: { decision: "SUPERSEDED", purgedAt: now, decidedAt: now } });
        await tx.signatureIdentityFile.updateMany({ where: { checkId: c.id, purgedAt: null }, data: { purgedAt: now } });
        old.push(...c.files.filter((x) => !x.purgedAt).map((x) => x.storageKey));
      }
      const attempt = (previous[0]?.attempt ?? 0) + 1;
      const check = await tx.signatureIdentityCheck.create({
        data: {
          id: randomUUID(), organizationId: f.organizationId, requestId: f.requestId, signerId: f.id, attempt, ocrStatus: verdict.ocrStatus, cpfRead: verdict.cpfRead, cpfMatch: verdict.cpfMatch,
          nameScore: verdict.nameScore, nameMatch: verdict.nameMatch, ocrMethod: verdict.method, ...faceData, noticeHash, submittedIp: meta.ipAddress ?? null, submittedUserAgent: meta.userAgent?.slice(0, 300) ?? null,
          retainUntil: retainUntilFor("PENDING", now),
          files: { create: prepared.map((p) => ({ id: p.id, organizationId: f.organizationId, kind: p.kind, mimeType: p.mime, sizeBytes: p.buffer.length, sha256: p.sha256, storageKey: storageKeyOf(f.organizationId, p.id) })) },
        },
      });
      await appendEvent(tx, {
        organizationId: f.organizationId, requestId: f.requestId, signerId: f.id, type: "IDENTITY_SUBMITTED", ip: meta.ipAddress, userAgent: meta.userAgent,
        data: { checkId: check.id, attempt, ocrStatus: verdict.ocrStatus, cpfMatch: verdict.cpfMatch, nameMatch: verdict.nameMatch, nameScore: verdict.nameScore, face: face ? { liveness: face.liveness, challenges: face.challenges, matchScore: face.matchScore, realScore: face.realScore, liveScore: face.liveScore, engine: face.engine, source: "browser" } : null, noticeHash, files: prepared.map((p) => ({ kind: p.kind, sha256: p.sha256, size: p.buffer.length })) },
      }, now);
      await audit({ action: "signature.identity_submitted", organizationId: f.organizationId, userId: null, resourceType: "signature_request", resourceId: f.requestId, metadata: { signerId: f.id, checkId: check.id, attempt, ocrStatus: verdict.ocrStatus }, meta: { ipAddress: meta.ipAddress, userAgent: meta.userAgent, correlationId: meta.correlationId } }, tx);
      return old;
    });
    for (const k of superseded) await deleteObject(k);
  } catch (e) {
    for (const k of written) await deleteObject(k);
    throw e;
  }
  return { submitted: true };
}

// ------------------------------------------------------------------ lado do escritório: revisão

export type IdentityFileView = { id: string; kind: string; label: string; sizeBytes: number; sha256: string; purged: boolean };
export type IdentityCheckView = {
  id: string; attempt: number; ocrStatus: string; ocrLabel: string; cpfRead: boolean; cpfMatch: boolean; nameMatch: boolean; nameScore: number; decision: string; decisionLabel: string;
  decidedAt: Date | null; decisionNote: string | null; createdAt: Date; retainUntil: Date; purged: boolean; files: IdentityFileView[];
  face: { liveness: string; challenges: string[]; realScore: number | null; liveScore: number | null; matchScore: number | null; engine: string | null };
};
export type IdentityReview = { requireIdentity: boolean; signers: { signerId: string; name: string; cpfMasked: string | null; signerStatus: string; checks: IdentityCheckView[] }[] };

async function mustFindRequest(ctx: TenantContext, requestId: string) {
  const r = await db.signatureRequest.findFirst({ where: { id: requestId, organizationId: ctx.organizationId, deletedAt: null, provider: LEGALOS_PROVIDER }, select: { id: true, caseId: true, status: true, requireIdentity: true, title: true } });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  if (r.caseId) await assertCaseVisible(ctx, r.caseId);
  return r;
}

/** Tela de revisão do advogado: resultado do OCR, arquivos (para abrir) e decisões. Só quem pode gravar documentos. */
export async function getIdentityReview(ctx: TenantContext, requestId: string): Promise<IdentityReview> {
  assertCan(ctx, "documents:write");
  const r = await mustFindRequest(ctx, requestId);
  if (!r.requireIdentity) return { requireIdentity: false, signers: [] };
  const signers = await db.signatureSigner.findMany({
    where: { requestId, organizationId: ctx.organizationId }, orderBy: { position: "asc" },
    include: { identityChecks: { orderBy: { attempt: "desc" }, include: { files: { orderBy: { createdAt: "asc" } } } } },
  });
  return {
    requireIdentity: true,
    signers: signers.map((s) => ({
      signerId: s.id, name: s.name, cpfMasked: maskCpf(s.cpf), signerStatus: s.status,
      checks: s.identityChecks.filter((c) => c.decision !== "SUPERSEDED").map((c) => ({
        id: c.id, attempt: c.attempt, ocrStatus: c.ocrStatus, ocrLabel: OCR_LABEL[c.ocrStatus] ?? c.ocrStatus, cpfRead: c.cpfRead, cpfMatch: c.cpfMatch, nameMatch: c.nameMatch, nameScore: c.nameScore,
        face: { liveness: c.faceLiveness ?? "SKIPPED", challenges: c.faceChallenges ? c.faceChallenges.split(",") : [], realScore: c.faceRealScore, liveScore: c.faceLiveScore, matchScore: c.faceMatchScore, engine: c.faceEngine },
        decision: c.decision, decisionLabel: DECISION_LABEL[c.decision] ?? c.decision, decidedAt: c.decidedAt, decisionNote: c.decisionNote, createdAt: c.createdAt, retainUntil: c.retainUntil, purged: Boolean(c.purgedAt),
        files: c.files.map((x) => ({ id: x.id, kind: x.kind, label: IDENTITY_KIND_LABEL[x.kind as IdentityKind] ?? x.kind, sizeBytes: x.sizeBytes, sha256: x.sha256, purged: Boolean(x.purgedAt) })),
      })),
    })),
  };
}

/** Abre uma imagem (decifra em memória). Escritório e permissão conferidos; cada abertura vai para a auditoria. */
export async function readIdentityFile(ctx: TenantContext, fileId: string): Promise<{ buffer: Buffer; mime: string; name: string }> {
  assertCan(ctx, "documents:write");
  if (!limiters.signatureIdentityView.check(ctx.userId)) throw new ValidationError("Muitas aberturas seguidas. Aguarde um instante.");
  const file = await db.signatureIdentityFile.findFirst({ where: { id: fileId, organizationId: ctx.organizationId }, include: { check: { select: { id: true, requestId: true, signerId: true } } } });
  if (!file) throw new NotFoundError("Arquivo não encontrado.");
  await mustFindRequest(ctx, file.check.requestId);
  if (file.purgedAt) throw new ConflictError("Estas imagens já foram apagadas (prazo de retenção ou pedido do titular).");
  const key = certKey();
  if (!key) throw new ValidationError("A chave do cofre (CERT_ENCRYPTION_KEY) não está configurada: não é possível abrir as imagens.");
  let buffer: Buffer;
  try {
    const sealed = (await readStream(await getObjectStream(file.storageKey), 12 * 1024 * 1024)).toString("utf8");
    buffer = openBytes(sealed, key);
  } catch {
    throw new ConflictError("Não consegui abrir este arquivo (ausente ou chave do cofre diferente da usada no envio).");
  }
  if (sha256Hex(buffer) !== file.sha256) throw new ConflictError("O arquivo não confere com o hash registrado e não será exibido.");
  await audit({ action: "signature.identity_viewed", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_identity_file", resourceId: file.id, metadata: { checkId: file.check.id, signerId: file.check.signerId, kind: file.kind }, meta: ctx.meta });
  return { buffer, mime: file.mimeType, name: `${file.kind.toLowerCase()}.${file.mimeType === "image/png" ? "png" : "jpg"}` };
}

const decisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  confirmedViewing: z.literal(true, { error: "Confirme que conferiu o documento e a selfie." }),
  note: z.string().trim().max(500).optional().transform((v) => v || undefined),
}).superRefine((v, c) => { if (v.decision === "REJECTED" && !v.note) c.addIssue({ code: "custom", path: ["note"], message: "Explique o motivo da reprovação." }); });

export type DecideResult = { decision: "APPROVED" | "REJECTED"; completed: boolean; reissued?: { sent: number; links: { signerId: string; name: string; url: string }[] } };

/** Aprova ou reprova. Aprovar é o que faz a assinatura contar; ao aprovar a última pendência o pedido é concluído e o PDF selado. Reprovar anula a assinatura daquele signatário e reenvia o link. */
export async function decideIdentity(ctx: TenantContext, checkId: string, raw: unknown, now = new Date()): Promise<DecideResult> {
  assertCan(ctx, "documents:write");
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const v = parsed.data;
  const found = await db.signatureIdentityCheck.findFirst({ where: { id: checkId, organizationId: ctx.organizationId }, select: { id: true, requestId: true, signerId: true } });
  if (!found) throw new NotFoundError("Conferência não encontrada.");
  await mustFindRequest(ctx, found.requestId);

  const out = await db.$transaction(async (tx) => {
    await lockRequest(tx, found.requestId);
    const c = await tx.signatureIdentityCheck.findUnique({ where: { id: checkId }, include: { files: true } });
    const r = await tx.signatureRequest.findUnique({ where: { id: found.requestId }, select: { status: true, caseId: true, title: true } });
    if (!c || !r) throw new NotFoundError("Conferência não encontrada.");
    if (c.decision !== "PENDING") throw new ConflictError("Esta conferência já foi decidida ou substituída.");
    if (r.status !== "PENDING") throw new ConflictError("Este pedido já foi encerrado.");
    if (c.purgedAt || c.files.every((x) => x.purgedAt)) throw new ConflictError("As imagens desta conferência já foram apagadas.");
    await tx.signatureIdentityCheck.update({ where: { id: c.id }, data: { decision: v.decision, decidedById: ctx.userId, decidedAt: now, decisionNote: v.note ?? null, retainUntil: retainUntilFor(v.decision, now) } });
    const base = { organizationId: c.organizationId, requestId: c.requestId, signerId: c.signerId, actorUserId: ctx.userId, ip: ctx.meta.ipAddress, userAgent: ctx.meta.userAgent };
    const data = { checkId: c.id, attempt: c.attempt, ocrStatus: c.ocrStatus, reviewedByPerson: true, note: v.note ?? null };
    if (v.decision === "APPROVED") {
      await appendEvent(tx, { ...base, type: "IDENTITY_APPROVED", data }, now);
      const signers = await tx.signatureSigner.findMany({ where: { requestId: c.requestId }, select: { status: true } });
      let completed = false;
      if (signers.every((s) => s.status === "SIGNED") && (await allIdentityApproved(tx, c.requestId))) {
        await markCompleted(tx, { organizationId: c.organizationId, requestId: c.requestId, title: r.title, caseId: r.caseId }, now, ctx.meta);
        completed = true;
      }
      await audit({ action: "signature.identity_approved", organizationId: c.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: c.requestId, metadata: { checkId: c.id, signerId: c.signerId, ocrStatus: c.ocrStatus }, meta: ctx.meta }, tx);
      return { completed };
    }
    const signer = await tx.signatureSigner.findUnique({ where: { id: c.signerId }, select: { status: true } });
    const voided = signer?.status === "SIGNED";
    await tx.signatureSigner.update({
      where: { id: c.signerId },
      data: {
        status: "PENDING", signedAt: null, signedIp: null, signedUserAgent: null, typedName: null, consentTextHash: null, codeVerifiedAt: null, codeVerifiedHash: null, tokenUsedAt: null,
        tokenHash: null, tokenExpiresAt: null, codeHash: null, codeSalt: null, codeExpiresAt: null, codeAttempts: 0, codeSentCount: 0, codeLastSentAt: null,
      },
    });
    await appendEvent(tx, { ...base, type: "IDENTITY_REJECTED", data: { ...data, signatureVoided: voided } }, now);
    await audit({ action: "signature.identity_rejected", organizationId: c.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: c.requestId, metadata: { checkId: c.id, signerId: c.signerId, voided }, meta: ctx.meta }, tx);
    return { completed: false };
  });

  if (v.decision === "APPROVED") {
    if (out.completed) await trySealRequest(found.requestId, ctx.organizationId);
    return { decision: "APPROVED", completed: out.completed };
  }
  let reissued: DecideResult["reissued"];
  try { reissued = await reissueLinks(ctx, found.requestId, found.signerId, now); } catch (e) {
    logger.warn("signature.identity.reissue_failed", { requestId: found.requestId, err: e instanceof Error ? e.message : String(e) });
  }
  return { decision: "REJECTED", completed: false, reissued };
}

// ------------------------------------------------------------------ retenção e exclusão (LGPD)

async function purgeCheck(checkId: string, now: Date, by: { userId: string | null; reason: "manual" | "retention"; meta?: TenantContext["meta"] }): Promise<boolean> {
  const c = await db.signatureIdentityCheck.findUnique({ where: { id: checkId }, include: { files: { where: { purgedAt: null } } } });
  if (!c || (c.purgedAt && c.files.length === 0)) return false;
  for (const f of c.files) await deleteObject(f.storageKey);
  await db.$transaction(async (tx) => {
    await tx.signatureIdentityFile.updateMany({ where: { checkId: c.id, purgedAt: null }, data: { purgedAt: now } });
    await tx.signatureIdentityCheck.update({ where: { id: c.id }, data: { purgedAt: now } });
    await appendEvent(tx, { organizationId: c.organizationId, requestId: c.requestId, signerId: c.signerId, type: "IDENTITY_PURGED", actorUserId: by.userId, data: { checkId: c.id, attempt: c.attempt, reason: by.reason, files: c.files.length } }, now);
    await audit({ action: "signature.identity_purged", organizationId: c.organizationId, userId: by.userId, resourceType: "signature_request", resourceId: c.requestId, metadata: { checkId: c.id, reason: by.reason, files: c.files.length }, meta: by.meta }, tx);
  });
  return true;
}

/** "Apagar imagens agora" (pedido do titular ou fim da necessidade). Mantém o resultado, as decisões e os hashes; o conteúdo some. */
export async function purgeIdentityFiles(ctx: TenantContext, checkId: string, now = new Date()): Promise<void> {
  assertCan(ctx, "documents:write");
  const c = await db.signatureIdentityCheck.findFirst({ where: { id: checkId, organizationId: ctx.organizationId }, select: { requestId: true } });
  if (!c) throw new NotFoundError("Conferência não encontrada.");
  await mustFindRequest(ctx, c.requestId);
  if (!(await purgeCheck(checkId, now, { userId: ctx.userId, reason: "manual", meta: ctx.meta }))) throw new ConflictError("As imagens desta conferência já foram apagadas.");
}

/** Rotina: apaga o que passou do prazo de retenção, o que ficou sem revisão em pedido encerrado há 30+ dias e o de pedidos excluídos. */
export async function purgeExpiredIdentity(now = new Date(), limit = 200): Promise<number> {
  const closedBefore = new Date(now.getTime() - 30 * 86_400_000);
  const due = await db.signatureIdentityCheck.findMany({
    where: {
      purgedAt: null,
      OR: [
        { retainUntil: { lte: now } },
        { decision: "PENDING", request: { status: { not: "PENDING" }, resolvedAt: { lte: closedBefore } } },
        { request: { deletedAt: { not: null } } },
      ],
    },
    select: { id: true }, take: limit, orderBy: { retainUntil: "asc" },
  });
  let n = 0;
  for (const c of due) if (await purgeCheck(c.id, now, { userId: null, reason: "retention" }).catch(() => false)) n++;
  return n;
}
