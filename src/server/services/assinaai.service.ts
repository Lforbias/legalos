import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { certKey } from "@/lib/security/pfx";
import { decryptSecret, encryptSecret } from "@/lib/security/totp";
import {
  ASSINAAI_PROVIDER, AssinaAiError, cancelEnvelope, createEnvelope, deleteWebhook, downloadSignedPdf, getAccount, getEnvelope, getSignedPdfUrl, isAssinaAiKey, keyHint,
  outcomeFromEnvelope, registerWebhook, resendLink, verifyWebhookSignature,
} from "@/lib/signatures/assinaai";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { appUrl } from "./auth.service";
import { assertCaseVisible } from "./case.service";
import { classifyFile, sanitizeFileName, storeNewDocument } from "./document.service";
import { resolveTenantContext } from "./tenant.service";
import { OWNER_ROLE_KEY } from "@/lib/permissions/roles";
import { SIGNATURE_KINDS } from "@/modules/signatures/schemas";
import { z } from "zod";
import { uuidSchema } from "@/lib/validation/common";

const MAX_PDF = 8 * 1024 * 1024;

function key(): Buffer {
  const k = certKey();
  if (!k) throw new ValidationError("O servidor ainda não tem a chave de criptografia (CERT_ENCRYPTION_KEY) para guardar a chave do Assina AI.");
  return k;
}

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
export const sendViaAssinaAiSchema = z.object({
  title: z.string().trim().min(2, "Informe o nome do documento.").max(200),
  kind: z.enum(SIGNATURE_KINDS).default("PROCURACAO"),
  signerName: z.string().trim().min(2, "Informe quem vai assinar.").max(200),
  channel: z.enum(["EMAIL", "WHATSAPP"]),
  signerEmail: optional(254),
  signerPhone: optional(30),
  clientId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  caseId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  remindAfterHours: z.coerce.number().int().min(1).max(24 * 60).default(72),
  deadline: optional(10),
  message: optional(500),
}).superRefine((v, ctx) => {
  if (v.channel === "EMAIL" && !(v.signerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.signerEmail))) ctx.addIssue({ code: "custom", path: ["signerEmail"], message: "Informe um e-mail válido de quem vai assinar." });
  if (v.channel === "WHATSAPP" && !(v.signerPhone && v.signerPhone.replace(/\D/g, "").length >= 10)) ctx.addIssue({ code: "custom", path: ["signerPhone"], message: "Informe o celular com DDD de quem vai assinar." });
  if (v.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(v.deadline)) ctx.addIssue({ code: "custom", path: ["deadline"], message: "Prazo inválido." });
});

async function account(organizationId: string) {
  return db.signatureProviderAccount.findUnique({ where: { organizationId_provider: { organizationId, provider: ASSINAAI_PROVIDER } } });
}
function apiKeyOf(acc: { apiKeyEnc: string }): string {
  return decryptSecret(acc.apiKeyEnc, key());
}
async function usableKey(organizationId: string): Promise<{ id: string; apiKey: string }> {
  const acc = await account(organizationId);
  if (!acc || !acc.enabled) throw new ValidationError("Conecte o Assina AI antes de enviar documentos por ele.");
  return { id: acc.id, apiKey: apiKeyOf(acc) };
}

function wrap(e: unknown): never {
  if (e instanceof AssinaAiError) throw new ValidationError(e.message);
  throw e;
}

export type AssinaAiStatus = { connected: boolean; keyHint: string | null; planName: string | null; lastStatus: string | null; lastMessage: string | null; lastEventAt: Date | null; webhookActive: boolean; webhookUrl: string | null };

/** Quem pode enviar precisa saber se há conta conectada; os detalhes só importam a quem gerencia integrações. */
export async function assinaAiStatus(ctx: TenantContext): Promise<AssinaAiStatus> {
  assertCan(ctx, "documents:read");
  const a = await account(ctx.organizationId);
  if (!a) return { connected: false, keyHint: null, planName: null, lastStatus: null, lastMessage: null, lastEventAt: null, webhookActive: false, webhookUrl: null };
  return { connected: a.enabled, keyHint: a.keyHint, planName: a.planName, lastStatus: a.lastStatus, lastMessage: a.lastMessage, lastEventAt: a.lastEventAt, webhookActive: !!a.webhookSecretEnc, webhookUrl: appUrl(`/api/webhooks/assinaai/${a.webhookToken}`) };
}

/** Confere a chave, cadastra o webhook (aviso automático de assinatura) e guarda tudo cifrado. */
export async function connectAssinaAi(ctx: TenantContext, rawKey: string) {
  assertCan(ctx, "integrations:manage");
  const apiKey = (rawKey ?? "").trim();
  if (!isAssinaAiKey(apiKey)) throw new ValidationError("Cole a chave completa do Assina AI (começa com sk_live_).", { apiKey: ["Chave inválida."] });
  const k = key();
  let plan: string | null;
  try { plan = (await getAccount(apiKey)).planName; } catch (e) { wrap(e); }

  const previous = await account(ctx.organizationId);
  if (previous?.webhookId) {
    try { await deleteWebhook(apiKeyOf(previous), previous.webhookId); } catch { /* webhook antigo pode já ter sido removido */ }
  }
  const webhookToken = previous?.webhookToken ?? randomBytes(24).toString("hex");
  let webhook: { id: string; secret: string } | null = null;
  let message = "Conectado. O Assina AI avisa o LegalOS assim que o documento é assinado.";
  try {
    webhook = await registerWebhook(apiKey, appUrl(`/api/webhooks/assinaai/${webhookToken}`));
  } catch (e) {
    message = `Conectado, mas o aviso automático não foi registrado (${e instanceof AssinaAiError ? e.message : "erro"}). O LegalOS confere os envios pendentes periodicamente e no botão "Conferir agora".`;
  }
  const data = { apiKeyEnc: encryptSecret(apiKey, k), keyHint: keyHint(apiKey), webhookToken, webhookSecretEnc: webhook ? encryptSecret(webhook.secret, k) : null, webhookId: webhook?.id ?? null, planName: plan, enabled: true, lastStatus: webhook ? "OK" : "WARN", lastMessage: message, lastCheckAt: new Date() };
  await db.signatureProviderAccount.upsert({
    where: { organizationId_provider: { organizationId: ctx.organizationId, provider: ASSINAAI_PROVIDER } },
    create: { organizationId: ctx.organizationId, provider: ASSINAAI_PROVIDER, ...data },
    update: data,
  });
  await audit({ action: "signature.provider.connect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_provider", resourceId: ASSINAAI_PROVIDER, meta: ctx.meta });
  return { webhookRegistered: !!webhook, message };
}

export async function disconnectAssinaAi(ctx: TenantContext) {
  assertCan(ctx, "integrations:manage");
  const a = await account(ctx.organizationId);
  if (!a) return;
  if (a.webhookId) {
    try { await deleteWebhook(apiKeyOf(a), a.webhookId); } catch { /* sem problema: o endereço deixa de aceitar entregas ao apagar a conta */ }
  }
  await db.signatureProviderAccount.delete({ where: { id: a.id } });
  await audit({ action: "signature.provider.disconnect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_provider", resourceId: ASSINAAI_PROVIDER, meta: ctx.meta });
}

/** Envia o PDF para assinatura no Assina AI e registra o pedido no LegalOS. */
export async function sendViaAssinaAi(ctx: TenantContext, raw: unknown, file: { name: string; buffer: Buffer }) {
  assertCan(ctx, "documents:write");
  const parsed = sendViaAssinaAiSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors as Record<string, string[]>;
    throw new ValidationError(Object.values(fields).flat()[0] ?? "Dados inválidos.", fields);
  }
  const v = parsed.data;
  if (!v.clientId && !v.caseId) throw new ValidationError("Escolha o cliente ou o processo.", { clientId: ["Escolha o cliente ou o processo."] });
  if (file.buffer.length === 0 || file.buffer.length > MAX_PDF) throw new ValidationError("O PDF precisa ter até 8 MB.");
  if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ValidationError("Envie um arquivo PDF.");
  if (v.caseId) await assertCaseVisible(ctx, v.caseId);
  if (v.clientId) {
    assertCan(ctx, "clients:read");
    if (!(await db.client.findFirst({ where: { id: v.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");
  }
  const { apiKey } = await usableKey(ctx.organizationId);
  const id = randomUUID();
  let env;
  try {
    env = await createEnvelope(apiKey, { fileName: file.name, pdf: file.buffer, documentName: v.title, signerName: v.signerName, channel: v.channel, email: v.signerEmail, phone: v.signerPhone, deadline: v.deadline, message: v.message }, id);
  } catch (e) { wrap(e); }
  try {
    await db.$transaction(async (tx) => {
      await tx.signatureRequest.create({
        data: {
          id, organizationId: ctx.organizationId, clientId: v.clientId ?? null, caseId: v.caseId ?? null, title: v.title, kind: v.kind, provider: ASSINAAI_PROVIDER, externalId: env.id, externalRecipientId: env.recipientId,
          signerName: v.signerName, signerEmail: v.channel === "EMAIL" ? v.signerEmail ?? null : null, signerPhone: v.channel === "WHATSAPP" ? v.signerPhone ?? null : null, remindAfterHours: v.remindAfterHours, createdById: ctx.userId,
          notes: v.channel === "WHATSAPP" ? "Enviado pelo Assina AI (WhatsApp)." : "Enviado pelo Assina AI (e-mail).",
        },
      });
      if (v.caseId) await tx.caseEvent.create({ data: { organizationId: ctx.organizationId, caseId: v.caseId, source: "AUTOMATIC", kind: "SIGNATURE_SENT", title: `Enviado para assinatura (Assina AI): ${v.title.slice(0, 100)}`, occurredAt: new Date(), createdById: ctx.userId } });
      await audit({ action: "signature.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: id, meta: ctx.meta }, tx);
    });
  } catch (e) {
    // o convite já saiu: tenta recolher o envelope para não deixar assinatura "fantasma" fora do controle
    try { await cancelEnvelope(apiKey, env.id); } catch { logger.error("assinaai: envelope criado e não registrado; cancelamento falhou", { envelopeId: env.id }); }
    throw e;
  }
  return { id, caseId: v.caseId ?? null };
}

type Pending = { id: string; organizationId: string; caseId: string | null; title: string; status: string };

/** Aplica o resultado vindo da plataforma (sem usuário logado). Idempotente: só muda quem ainda está PENDING. */
async function applyOutcome(r: Pending, outcome: "SIGNED" | "CANCELED"): Promise<boolean> {
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    const changed = await tx.signatureRequest.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: outcome, resolvedAt: new Date() } });
    if (changed.count === 0) return false;
    if (r.caseId) {
      const label = outcome === "SIGNED" ? "Assinado" : "Pedido de assinatura cancelado";
      await tx.caseEvent.create({ data: { organizationId: r.organizationId, caseId: r.caseId, source: "AUTOMATIC", kind: "SIGNATURE_RESULT", title: `${label} (Assina AI): ${r.title.slice(0, 100)}`, occurredAt: new Date() } });
    }
    await audit({ action: `signature.${outcome.toLowerCase()}`, organizationId: r.organizationId, userId: null, resourceType: "signature_request", resourceId: r.id, meta: { ipAddress: null, userAgent: "assinaai", correlationId: "assinaai" } as never }, tx);
    return true;
  });
}

async function syncOne(apiKey: string, r: Pending & { externalId: string | null }): Promise<"SIGNED" | "CANCELED" | null> {
  if (!r.externalId) return null;
  const env = await getEnvelope(apiKey, r.externalId);
  const outcome = outcomeFromEnvelope(env.status, env.recipients.map((x) => x.status));
  if (outcome) {
    await applyOutcome(r, outcome);
    if (outcome === "SIGNED") await trySaveSignedDocument(r.id, r.organizationId);
  }
  return outcome;
}

// ---------------- PDF assinado → pasta do cliente ----------------

const signedKey = (requestId: string) => `assinaai-signed:${requestId}`;
const SIGNED_CATEGORY: Record<string, string> = { PROCURACAO: "PROCURACAO", CONTRATO: "CONTRATO" };

/** Quem "assina" a gravação automática: quem enviou o pedido; se não puder mais, um sócio do escritório. */
async function systemContext(organizationId: string, preferUserId: string | null) {
  if (preferUserId) {
    const c = await resolveTenantContext(preferUserId, organizationId, { userAgent: "assinaai", correlationId: "assinaai" });
    if (c?.permissions.has("documents:write")) return c;
  }
  const owner = await db.membership.findFirst({ where: { organizationId, status: "ACTIVE", role: { key: OWNER_ROLE_KEY }, user: { disabledAt: null } }, select: { userId: true }, orderBy: { createdAt: "asc" } });
  const c = owner ? await resolveTenantContext(owner.userId, organizationId, { userAgent: "assinaai", correlationId: "assinaai" }) : null;
  if (!c) throw new ValidationError("Não há usuário ativo no escritório para guardar o documento.");
  return c;
}

export type SaveSignedResult = { status: "saved" | "already" | "skipped"; documentId?: string };

/**
 * Baixa o PDF assinado e guarda em Documentos (processo + cliente do pedido); o envio ao Drive segue o padrão dos demais documentos
 * (pasta do cliente/processo, automático). Idempotente: `externalKey` por pedido + conferência de SHA-256. Lança erro se falhar.
 * `force`: refaz mesmo que alguém tenha excluído o documento antes (botão manual).
 */
export async function saveSignedDocument(requestId: string, organizationId: string, opts: { actor?: TenantContext; force?: boolean } = {}): Promise<SaveSignedResult> {
  const r = await db.signatureRequest.findFirst({
    where: { id: requestId, organizationId, provider: ASSINAAI_PROVIDER, deletedAt: null },
    select: { id: true, title: true, kind: true, status: true, externalId: true, clientId: true, caseId: true, signerName: true, resolvedAt: true, createdById: true },
  });
  if (!r || r.status !== "SIGNED" || !r.externalId || (!r.clientId && !r.caseId)) return { status: "skipped" };
  const externalKey = signedKey(r.id);
  const existing = await db.document.findUnique({ where: { organizationId_externalKey: { organizationId, externalKey } }, select: { id: true, deletedAt: true } });
  if (existing && !existing.deletedAt) return { status: "already", documentId: existing.id };
  if (existing && !opts.force) return { status: "skipped" }; // excluído de propósito: não ressuscita sozinho

  const ctx = opts.actor ?? (await systemContext(organizationId, r.createdById));
  if (opts.actor) {
    assertCan(ctx, "documents:write");
    if (r.caseId) await assertCaseVisible(ctx, r.caseId);
  }
  const { apiKey } = await usableKey(organizationId);
  let buffer: Buffer;
  try {
    const url = await getSignedPdfUrl(apiKey, r.externalId);
    if (!url) throw new ValidationError("O Assina AI ainda não liberou o PDF assinado. Tente de novo em instantes.");
    buffer = await downloadSignedPdf(url);
  } catch (e) { wrap(e); }

  const sha = createHash("sha256").update(buffer).digest("hex");
  const sameFile = await db.document.findFirst({ where: { organizationId, sha256: sha, deletedAt: null, OR: [...(r.caseId ? [{ caseId: r.caseId }] : []), ...(r.clientId ? [{ clientId: r.clientId }] : [])] }, select: { id: true } });
  if (sameFile) return { status: "already", documentId: sameFile.id };

  const { name, mime } = classifyFile(sanitizeFileName(`${r.title} — assinado.pdf`), buffer);
  const when = (r.resolvedAt ?? new Date()).toLocaleDateString("pt-BR", { timeZone: ctx.timezone });
  if (existing) await db.document.update({ where: { id: existing.id }, data: { externalKey: null } }); // o anterior foi excluído: libera a chave
  let doc;
  try {
    doc = await storeNewDocument(ctx, { caseId: r.caseId, clientId: r.clientId }, { name, mime, buffer }, {
      category: SIGNED_CATEGORY[r.kind] ?? "OUTROS", description: `Assinado eletronicamente pelo Assina AI em ${when} (${r.signerName}).`, source: "UPLOAD", templateId: null, externalKey,
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") { // outra entrega do mesmo aviso gravou primeiro
      const again = await db.document.findUnique({ where: { organizationId_externalKey: { organizationId, externalKey } }, select: { id: true } });
      if (again) return { status: "already", documentId: again.id };
    }
    throw e;
  }
  await audit({ action: "signature.signed_saved", organizationId, userId: opts.actor?.userId ?? null, resourceType: "signature_request", resourceId: r.id, metadata: { documentId: doc.id, sha256: sha, size: buffer.length }, meta: opts.actor?.meta });
  return { status: "saved", documentId: doc.id };
}

/** Versão que nunca derruba quem chamou (webhook, rotina): registra a falha em log e na auditoria para permitir nova tentativa. */
export async function trySaveSignedDocument(requestId: string, organizationId: string): Promise<SaveSignedResult | null> {
  try {
    return await saveSignedDocument(requestId, organizationId);
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    logger.warn("assinaai: não consegui guardar o PDF assinado", { requestId, organizationId, err: message });
    await audit({ action: "signature.signed_save_failed", organizationId, userId: null, resourceType: "signature_request", resourceId: requestId, result: "FAILURE", metadata: { error: message } }).catch(() => undefined);
    return null;
  }
}

/** Botão "Salvar na pasta do cliente": tenta de novo (ou pela primeira vez) e devolve o erro em português se não der. */
export async function saveSignedDocumentNow(ctx: TenantContext, id: string): Promise<SaveSignedResult> {
  assertCan(ctx, "documents:write");
  const r = await db.signatureRequest.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null, provider: ASSINAAI_PROVIDER }, select: { status: true, clientId: true, caseId: true } });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  if (r.status !== "SIGNED") throw new ValidationError("Este documento ainda não foi assinado.");
  if (!r.clientId && !r.caseId) throw new ValidationError("Este pedido não está ligado a um cliente nem a um processo.");
  try {
    return await saveSignedDocument(id, ctx.organizationId, { actor: ctx, force: true });
  } catch (e) {
    await audit({ action: "signature.signed_save_failed", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: id, result: "FAILURE", metadata: { error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }, meta: ctx.meta }).catch(() => undefined);
    throw e;
  }
}

/** Rede de segurança: assinados nos últimos 14 dias que ainda não têm o PDF guardado (download que falhou). */
async function retryMissingSignedDocuments(limit = 10): Promise<number> {
  const since = new Date(Date.now() - 14 * 86_400_000);
  const rows = await db.signatureRequest.findMany({ where: { provider: ASSINAAI_PROVIDER, status: "SIGNED", deletedAt: null, externalId: { not: null }, resolvedAt: { gte: since }, OR: [{ clientId: { not: null } }, { caseId: { not: null } }] }, orderBy: { resolvedAt: "desc" }, take: 200, select: { id: true, organizationId: true } });
  if (!rows.length) return 0;
  const have = new Set((await db.document.findMany({ where: { externalKey: { in: rows.map((x) => signedKey(x.id)) } }, select: { externalKey: true } })).map((d) => d.externalKey));
  let saved = 0, tried = 0;
  for (const x of rows) {
    if (have.has(signedKey(x.id))) continue;
    if (tried++ >= limit) break;
    const res = await trySaveSignedDocument(x.id, x.organizationId);
    if (res?.status === "saved") saved++;
  }
  return saved;
}

/** Botão "Conferir agora": pergunta ao Assina AI o estado deste pedido. */
export async function syncSignatureNow(ctx: TenantContext, id: string) {
  assertCan(ctx, "documents:write");
  const r = await db.signatureRequest.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null, provider: ASSINAAI_PROVIDER }, select: { id: true, organizationId: true, caseId: true, title: true, status: true, externalId: true } });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  if (r.status !== "PENDING") return { outcome: r.status };
  const { apiKey } = await usableKey(ctx.organizationId);
  try { return { outcome: (await syncOne(apiKey, r)) ?? "PENDING" }; } catch (e) { wrap(e); }
}

/** Reenvia o link de assinatura (e-mail ou WhatsApp) e conta como cobrança. */
export async function resendViaAssinaAi(ctx: TenantContext, id: string) {
  assertCan(ctx, "documents:write");
  const r = await db.signatureRequest.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null, provider: ASSINAAI_PROVIDER }, select: { id: true, status: true, externalId: true, externalRecipientId: true, signerEmail: true, signerPhone: true } });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  if (r.status !== "PENDING") throw new ValidationError("Este pedido já foi encerrado.");
  if (!r.externalId || !r.externalRecipientId) throw new ValidationError("Este pedido não tem o destinatário do Assina AI registrado.");
  const { apiKey } = await usableKey(ctx.organizationId);
  try { await resendLink(apiKey, r.externalId, r.externalRecipientId, r.signerEmail ? { channel: "EMAIL", email: r.signerEmail } : { channel: "WHATSAPP", phone: r.signerPhone }); } catch (e) { wrap(e); }
  await db.signatureRequest.update({ where: { id }, data: { lastReminderAt: new Date(), remindersCount: { increment: 1 } } });
  await audit({ action: "signature.remind", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: id, meta: ctx.meta });
}

/** Link novo do PDF assinado (vale 90 min). */
export async function signedPdfLink(ctx: TenantContext, id: string): Promise<string> {
  assertCan(ctx, "documents:read");
  const r = await db.signatureRequest.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null, provider: ASSINAAI_PROVIDER }, select: { externalId: true, status: true, caseId: true } });
  if (!r?.externalId) throw new NotFoundError("Documento assinado não encontrado.");
  if (r.caseId) await assertCaseVisible(ctx, r.caseId);
  if (r.status !== "SIGNED") throw new ValidationError("Este documento ainda não foi assinado.");
  const { apiKey } = await usableKey(ctx.organizationId);
  try {
    const url = await getSignedPdfUrl(apiKey, r.externalId);
    if (!url) throw new ValidationError("O Assina AI ainda não liberou o PDF assinado. Tente de novo em instantes.");
    return url;
  } catch (e) { wrap(e); }
}

/** Ao cancelar/recusar no LegalOS, recolhe o envelope no Assina AI (melhor esforço: o pedido local já foi encerrado). */
export async function cancelProviderEnvelope(organizationId: string, externalId: string | null): Promise<void> {
  if (!externalId) return;
  try {
    const { apiKey } = await usableKey(organizationId);
    await cancelEnvelope(apiKey, externalId);
  } catch (e) {
    logger.warn("assinaai: não consegui cancelar o envelope", { organizationId, err: e instanceof Error ? e.message : String(e) });
  }
}

const WebhookPayload = z.object({ eventType: z.string().optional(), envelopeId: z.string().min(1), status: z.string().optional(), signatures: z.array(z.object({ recipient: z.object({ status: z.string().optional() }).optional() })).optional() });

/** Recebe o aviso do Assina AI. Responde 401 se a assinatura HMAC não bate; 200 para o que é válido (mesmo que o pedido não exista). */
export async function handleAssinaAiWebhook(token: string, rawBody: Buffer, signature: string | null): Promise<{ status: number }> {
  const acc = await db.signatureProviderAccount.findUnique({ where: { webhookToken: token } });
  if (!acc || !acc.enabled || !acc.webhookSecretEnc) return { status: 404 };
  const k = certKey();
  if (!k) return { status: 503 };
  let secret: string;
  try { secret = decryptSecret(acc.webhookSecretEnc, k); } catch { return { status: 500 }; }
  if (!verifyWebhookSignature(rawBody, signature, secret)) return { status: 401 };
  let payload: z.infer<typeof WebhookPayload>;
  try { payload = WebhookPayload.parse(JSON.parse(rawBody.toString("utf8"))); } catch { return { status: 400 }; }
  const outcome = outcomeFromEnvelope(payload.status, (payload.signatures ?? []).map((s) => s.recipient?.status ?? null));
  const r = await db.signatureRequest.findFirst({ where: { organizationId: acc.organizationId, provider: ASSINAAI_PROVIDER, externalId: payload.envelopeId, deletedAt: null }, select: { id: true, organizationId: true, caseId: true, title: true, status: true } });
  await db.signatureProviderAccount.update({ where: { id: acc.id }, data: { lastEventAt: new Date(), lastStatus: "OK" } });
  if (r && outcome) {
    await applyOutcome(r, outcome);
    // também na reentrega: se o download falhou da primeira vez, o aviso repetido tenta de novo (idempotente)
    if (outcome === "SIGNED") await trySaveSignedDocument(r.id, r.organizationId);
  }
  return { status: 200 };
}

/** Rotina periódica: confere no Assina AI os pedidos ainda pendentes (rede de segurança para webhook que falhou). */
export async function runAssinaAiSync(limitPerAccount = 40): Promise<{ accounts: number; checked: number; updated: number; failed: number; documentsSaved: number }> {
  const accounts = await db.signatureProviderAccount.findMany({ where: { provider: ASSINAAI_PROVIDER, enabled: true } });
  let checked = 0, updated = 0, failed = 0;
  for (const acc of accounts) {
    let apiKey: string;
    try { apiKey = apiKeyOf(acc); } catch { failed++; continue; }
    const rows = await db.signatureRequest.findMany({ where: { organizationId: acc.organizationId, provider: ASSINAAI_PROVIDER, status: "PENDING", deletedAt: null, externalId: { not: null } }, orderBy: { updatedAt: "asc" }, take: limitPerAccount, select: { id: true, organizationId: true, caseId: true, title: true, status: true, externalId: true } });
    for (const r of rows) {
      try {
        checked++;
        if (await syncOne(apiKey, r)) updated++;
        else await db.signatureRequest.update({ where: { id: r.id }, data: { updatedAt: new Date() } });
      } catch (e) {
        failed++;
        if (e instanceof AssinaAiError && e.authFailed) {
          await db.signatureProviderAccount.update({ where: { id: acc.id }, data: { lastStatus: "ERROR", lastMessage: e.message, lastCheckAt: new Date() } });
          break;
        }
        if (e instanceof AssinaAiError && e.status === 429) break;
      }
    }
    await db.signatureProviderAccount.update({ where: { id: acc.id }, data: { lastCheckAt: new Date() } });
  }
  let documentsSaved = 0;
  try { documentsSaved = await retryMissingSignedDocuments(); } catch (e) { logger.warn("assinaai: repasse dos PDFs assinados falhou", { err: e instanceof Error ? e.message : String(e) }); }
  return { accounts: accounts.length, checked, updated, failed, documentsSaved };
}
