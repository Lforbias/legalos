import type { Prisma, SignatureStatus } from "@prisma/client";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { isSignatureOverdue } from "@/lib/signatures/elapsed";
import { assertCan, type TenantContext } from "@/server/context";
import { createSignatureSchema, resolveSignatureSchema, type CreateSignatureInput } from "@/modules/signatures/schemas";
import { audit } from "./audit.service";
import { assertCaseVisible, logCaseEvent, hiddenCaseIds } from "./case.service";
import { cancelProviderEnvelope } from "./assinaai.service";
import { cancelLegalosRequest } from "./signature-legalos.service";
import { parseHttpsUrl } from "./linked-document.service";

const LIST_SELECT = {
  id: true, title: true, kind: true, provider: true, documentUrl: true, signedUrl: true, signerName: true, signerEmail: true, signerPhone: true,
  status: true, sentAt: true, remindAfterHours: true, lastReminderAt: true, remindersCount: true, resolvedAt: true, notes: true, clientId: true, caseId: true,
  expiresAt: true, expiredAt: true, sequential: true, finalDocumentId: true, sealedAt: true, requireIdentity: true,
  signers: { select: { id: true, position: true, name: true, status: true, channel: true, phone: true, identityChecks: { where: { decision: { in: ["PENDING", "APPROVED"] } }, select: { decision: true, ocrStatus: true }, orderBy: { attempt: "desc" }, take: 1 } }, orderBy: { position: "asc" } },
  client: { select: { id: true, name: true } },
  case: { select: { id: true, title: true, number: true } },
} satisfies Prisma.SignatureRequestSelect;

/** `signedDocumentId`: documento do PDF assinado já guardado na pasta do cliente (só pedidos do Assina AI já assinados). */
export type SignatureRow = Prisma.SignatureRequestGetPayload<{ select: typeof LIST_SELECT }> & { signedDocumentId?: string | null };
export type SignatureFilters = { status?: SignatureStatus | "overdue"; clientId?: string; caseId?: string; take?: number };

async function assertOwners(ctx: TenantContext, owner: { clientId?: string; caseId?: string }) {
  if (owner.caseId) await assertCaseVisible(ctx, owner.caseId);
  if (owner.clientId) {
    assertCan(ctx, "clients:read");
    if (!(await db.client.findFirst({ where: { id: owner.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");
  }
}

export async function listSignatures(ctx: TenantContext, f: SignatureFilters = {}): Promise<SignatureRow[]> {
  assertCan(ctx, "documents:read");
  await assertOwners(ctx, f);
  const hidden = await hiddenCaseIds(ctx);
  const where: Prisma.SignatureRequestWhereInput = {
    ...(hidden.length ? { AND: [{ OR: [{ caseId: null }, { caseId: { notIn: hidden } }] }] } : {}),
    organizationId: ctx.organizationId,
    deletedAt: null,
    ...(f.clientId ? { clientId: f.clientId } : {}),
    ...(f.caseId ? { caseId: f.caseId } : {}),
    ...(f.status && f.status !== "overdue" ? { status: f.status } : {}),
    ...(f.status === "overdue" ? { status: "PENDING" } : {}),
  };
  const rows = await db.signatureRequest.findMany({ where, orderBy: [{ status: "asc" }, { sentAt: "asc" }], take: Math.min(f.take ?? 200, 500), select: LIST_SELECT });
  const signed = rows.filter((r) => r.status === "SIGNED" && r.provider === "ASSINA_AI");
  const saved = signed.length
    ? await db.document.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, externalKey: { in: signed.map((r) => `assinaai-signed:${r.id}`) } }, select: { id: true, externalKey: true } })
    : [];
  const byKey = new Map(saved.map((d) => [d.externalKey, d.id]));
  const withDoc: SignatureRow[] = rows.map((r) => ({ ...r, signedDocumentId: byKey.get(`assinaai-signed:${r.id}`) ?? null }));
  // "overdue" depende do prazo de cada pedido (coluna), então filtra aqui
  return f.status === "overdue" ? withDoc.filter((r) => isSignatureOverdue(r)) : withDoc;
}

export async function signatureCounts(ctx: TenantContext) {
  assertCan(ctx, "documents:read");
  const pending = await db.signatureRequest.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: "PENDING" }, select: { status: true, sentAt: true, lastReminderAt: true, remindAfterHours: true } });
  const [signed, refused] = await Promise.all([
    db.signatureRequest.count({ where: { organizationId: ctx.organizationId, deletedAt: null, status: "SIGNED" } }),
    db.signatureRequest.count({ where: { organizationId: ctx.organizationId, deletedAt: null, status: "REFUSED" } }),
  ]);
  return { pending: pending.length, overdue: pending.filter((r) => isSignatureOverdue(r)).length, signed, refused };
}

/** Pendentes que já passaram do prazo de cobrança, os mais antigos primeiro (alerta e contagem). */
export async function overdueSignatures(ctx: TenantContext, take = 50) {
  assertCan(ctx, "documents:read");
  const rows = await db.signatureRequest.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, status: "PENDING" }, orderBy: { sentAt: "asc" }, take: 500, select: LIST_SELECT });
  const now = new Date();
  const late = rows.filter((r) => isSignatureOverdue(r, now)).sort((a, b) => (a.lastReminderAt ?? a.sentAt).getTime() - (b.lastReminderAt ?? b.sentAt).getTime());
  return { total: late.length, rows: late.slice(0, take) };
}

export async function createSignature(ctx: TenantContext, raw: unknown) {
  assertCan(ctx, "documents:write");
  const parsed = createSignatureSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors as Record<string, string[]>;
    throw new ValidationError(Object.values(fields).flat()[0] ?? "Dados inválidos.", fields);
  }
  const v: CreateSignatureInput = parsed.data;
  if (!v.caseId && !v.clientId) throw new ValidationError("Escolha o cliente ou o processo.", { clientId: ["Escolha o cliente ou o processo."] });
  await assertOwners(ctx, v);
  const documentUrl = v.documentUrl ? parseHttpsUrl(v.documentUrl).url : null;
  return db.$transaction(async (tx) => {
    const r = await tx.signatureRequest.create({
      data: {
        organizationId: ctx.organizationId, clientId: v.clientId ?? null, caseId: v.caseId ?? null, title: v.title, kind: v.kind, provider: "MANUAL", documentUrl,
        signerName: v.signerName, signerEmail: v.signerEmail ?? null, signerPhone: v.signerPhone ?? null, remindAfterHours: v.remindAfterHours, notes: v.notes ?? null, createdById: ctx.userId,
      },
      select: { id: true, caseId: true },
    });
    if (r.caseId) await logCaseEvent(tx, ctx, r.caseId, { kind: "SIGNATURE_SENT", title: `Enviado para assinatura: ${v.title.slice(0, 120)}` });
    await audit({ action: "signature.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: r.id, meta: ctx.meta }, tx);
    return r;
  });
}

async function mustFind(ctx: TenantContext, id: string) {
  const r = await db.signatureRequest.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, title: true, status: true, caseId: true, clientId: true, provider: true, externalId: true } });
  if (!r) throw new NotFoundError("Pedido de assinatura não encontrado.");
  await assertOwners(ctx, { caseId: r.caseId ?? undefined });
  return r;
}

/** Marca o resultado: assinada, recusada ou cancelada. Só vale para pedidos ainda pendentes. */
export async function resolveSignature(ctx: TenantContext, id: string, raw: unknown) {
  assertCan(ctx, "documents:write");
  const parsed = resolveSignatureSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError("Resultado inválido.");
  const r = await mustFind(ctx, id);
  if (r.status !== "PENDING") throw new ValidationError("Este pedido já foi encerrado.");
  if (r.provider === "LEGALOS") {
    // Assinatura LegalOS: "assinada" só vem do próprio fluxo (link + código). O escritório pode cancelar ou registrar recusa.
    if (parsed.data.outcome === "SIGNED") throw new ValidationError("Na Assinatura LegalOS o documento fica assinado quando o signatário assina pelo link.");
    await cancelLegalosRequest(ctx, id, parsed.data.outcome);
    return;
  }
  const signedUrl = parsed.data.outcome === "SIGNED" && parsed.data.signedUrl ? parseHttpsUrl(parsed.data.signedUrl).url : null;
  await db.$transaction(async (tx) => {
    await tx.signatureRequest.update({ where: { id }, data: { status: parsed.data.outcome, resolvedAt: new Date(), signedUrl } });
    if (r.caseId) {
      const label = parsed.data.outcome === "SIGNED" ? "Assinado" : parsed.data.outcome === "REFUSED" ? "Assinatura recusada" : "Pedido de assinatura cancelado";
      await logCaseEvent(tx, ctx, r.caseId, { kind: "SIGNATURE_RESULT", title: `${label}: ${r.title.slice(0, 120)}` });
    }
    await audit({ action: `signature.${parsed.data.outcome.toLowerCase()}`, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: id, meta: ctx.meta }, tx);
  });
  // pedido enviado pelo Assina AI e encerrado aqui sem ter sido assinado: recolhe o envelope lá também
  if (r.provider === "ASSINA_AI" && parsed.data.outcome !== "SIGNED") await cancelProviderEnvelope(ctx.organizationId, r.externalId);
}

/** Registra que o escritório cobrou de novo: reinicia a contagem do prazo de cobrança e mantém a data original de envio. */
export async function registerReminder(ctx: TenantContext, id: string) {
  assertCan(ctx, "documents:write");
  const r = await mustFind(ctx, id);
  if (r.status !== "PENDING") throw new ValidationError("Este pedido já foi encerrado.");
  const now = new Date();
  await db.signatureRequest.update({ where: { id }, data: { lastReminderAt: now, remindersCount: { increment: 1 } } });
  await audit({ action: "signature.remind", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: id, meta: ctx.meta });
}
