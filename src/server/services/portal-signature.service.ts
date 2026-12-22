import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { newToken, hashToken, LEGALOS_PROVIDER, normalizeCpf } from "@/lib/signatures/legalos";
import { RateLimiter } from "@/lib/security/rate-limit";
import { normalizeEmail } from "@/lib/validation/email";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import type { TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { appUrl } from "./auth.service";
import { portalCaseWhere, portalClientIds } from "./portal.service";
import { appendEvent } from "./signature-legalos.service";

/**
 * Assinaturas no portal do cliente. Isolamento: só entram pedidos LEGALOS do escritório do usuário, ligados a um cliente a que ele tem acesso ativo
 * ao portal e em que ele é um dos signatários (mesmo e-mail, celular ou CPF do cadastro do cliente). Link/token nunca aparece em lista:
 * só é gerado sob clique (`openPortalSignatureLink`).
 */
const linkLimiter = new RateLimiter(10, 60_000);

type SignerLike = { email: string | null; phone: string | null; cpf: string | null };
type Identity = { emails: Set<string>; phones: Set<string>; cpfs: Set<string> };

async function identityOf(ctx: TenantContext, clientIds: string[], userId: string | null): Promise<Identity> {
  const [user, clients] = await Promise.all([
    userId ? db.user.findUnique({ where: { id: userId }, select: { email: true } }) : null,
    db.client.findMany({ where: { organizationId: ctx.organizationId, id: { in: clientIds }, deletedAt: null }, select: { email: true, phone: true, document: true } }),
  ]);
  const emails = new Set<string>();
  const phones = new Set<string>();
  const cpfs = new Set<string>();
  for (const e of [user?.email, ...clients.map((c) => c.email)]) { const n = e ? normalizeEmail(e) : ""; if (n) emails.add(n); }
  for (const p of clients.map((c) => c.phone)) { const n = p ? normalizeWaId(p) : null; if (n) phones.add(n); }
  for (const d of clients.map((c) => c.document)) { const n = d ? normalizeCpf(d) : null; if (n) cpfs.add(n); }
  return { emails, phones, cpfs };
}

function isMe(s: SignerLike, id: Identity): boolean {
  const e = s.email ? normalizeEmail(s.email) : "";
  const p = s.phone ? normalizeWaId(s.phone) : null;
  const c = s.cpf ? normalizeCpf(s.cpf) : null;
  return Boolean((e && id.emails.has(e)) || (p && id.phones.has(p)) || (c && id.cpfs.has(c)));
}

export type PortalToSign = { id: string; title: string; expiresAt: Date | null; createdAt: Date; canSignNow: boolean; others: { name: string; signed: boolean }[]; caseId: string | null };
export type PortalSigned = { id: string; title: string; resolvedAt: Date | null; documentId: string; sizeBytes: number; caseId: string | null };

export type PortalSignatures = { toSign: PortalToSign[]; signed: PortalSigned[] };

export async function listPortalSignatures(ctx: TenantContext, now = new Date()): Promise<PortalSignatures> {
  return queryPortalSignatures(ctx, await portalClientIds(ctx), ctx.userId, now);
}

/** Mesma consulta para o portal e para a prévia do escritório (`userId` nulo: a prévia só reconhece o cadastro do cliente). Quem chama valida o acesso. */
export async function queryPortalSignatures(ctx: TenantContext, ids: string[], userId: string | null, now = new Date()): Promise<PortalSignatures> {
  if (!ids.length) return { toSign: [], signed: [] };
  const identity = await identityOf(ctx, ids, userId);
  const pending = await db.signatureRequest.findMany({
    where: { organizationId: ctx.organizationId, provider: LEGALOS_PROVIDER, deletedAt: null, status: "PENDING", expiredAt: null, clientId: { in: ids }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    orderBy: { sentAt: "desc" },
    take: 100,
    include: { signers: { orderBy: { position: "asc" } } },
  });
  const toSign: PortalToSign[] = [];
  for (const r of pending) {
    const me = r.signers.find((s) => s.status === "PENDING" && isMe(s, identity));
    if (!me) continue;
    const blocked = r.sequential && r.signers.some((s) => s.position < me.position && s.status !== "SIGNED");
    toSign.push({ id: r.id, caseId: r.caseId, title: r.title, expiresAt: r.expiresAt, createdAt: r.createdAt, canSignNow: !blocked, others: r.signers.filter((s) => s.id !== me.id).map((s) => ({ name: s.name, signed: s.status === "SIGNED" })) });
  }
  const done = await db.signatureRequest.findMany({
    where: { organizationId: ctx.organizationId, provider: LEGALOS_PROVIDER, deletedAt: null, status: "SIGNED", clientId: { in: ids }, finalDocumentId: { not: null } },
    orderBy: { resolvedAt: "desc" },
    take: 100,
    select: { id: true, caseId: true, title: true, resolvedAt: true, finalDocumentId: true },
  });
  const docs = done.length
    ? await db.document.findMany({
        where: { organizationId: ctx.organizationId, id: { in: done.map((d) => d.finalDocumentId as string) }, deletedAt: null, sharedWithPortal: true, OR: [{ clientId: { in: ids } }, { case: { is: portalCaseWhere(ctx, ids) } }] },
        select: { id: true, sizeBytes: true },
      })
    : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const signed = done.flatMap((d) => { const doc = byId.get(d.finalDocumentId as string); return doc ? [{ id: d.id, caseId: d.caseId, title: d.title, resolvedAt: d.resolvedAt, documentId: doc.id, sizeBytes: doc.sizeBytes }] : []; });
  return { toSign, signed };
}

/**
 * Sob clique do cliente autenticado: emite um link novo para o signatário que é ele (o anterior, enviado por e-mail/WhatsApp, deixa de valer)
 * e devolve a URL de `/assinar/[token]`. Nada é enviado por e-mail/WhatsApp; o código de 6 dígitos continua indo ao canal cadastrado do signatário.
 */
export async function openPortalSignatureLink(ctx: TenantContext, requestId: string, now = new Date()): Promise<{ url: string }> {
  const ids = await portalClientIds(ctx);
  if (!linkLimiter.check(`u:${ctx.userId}`)) throw new ConflictError("Muitas tentativas. Aguarde um instante.");
  const notFound = new NotFoundError("Pedido de assinatura não encontrado.");
  if (!ids.length) throw notFound;
  const r = await db.signatureRequest.findFirst({
    where: { id: requestId, organizationId: ctx.organizationId, provider: LEGALOS_PROVIDER, deletedAt: null, clientId: { in: ids } },
    include: { signers: { orderBy: { position: "asc" } } },
  });
  if (!r) throw notFound;
  const identity = await identityOf(ctx, ids, ctx.userId);
  const me = r.signers.find((s) => s.status === "PENDING" && isMe(s, identity));
  if (!me) throw notFound;
  if (r.status !== "PENDING" || r.expiredAt || (r.expiresAt && r.expiresAt <= now)) throw new ConflictError("Este pedido não está mais disponível para assinatura. Fale com o escritório.");
  if (r.sequential && r.signers.some((s) => s.position < me.position && s.status !== "SIGNED")) throw new ConflictError("Ainda não é a sua vez de assinar. Você será avisado quando chegar.");
  const token = newToken();
  await db.$transaction(async (tx) => {
    await tx.signatureSigner.update({ where: { id: me.id }, data: { tokenHash: hashToken(token), tokenExpiresAt: r.expiresAt, tokenUsedAt: null, codeHash: null, codeSalt: null, codeExpiresAt: null, codeAttempts: 0, codeSentCount: 0, codeLastSentAt: null } });
    await appendEvent(tx, { organizationId: ctx.organizationId, requestId: r.id, signerId: me.id, type: "LINK_REISSUED", actorUserId: ctx.userId, ip: ctx.meta.ipAddress, userAgent: ctx.meta.userAgent, data: { via: "portal" } }, now);
    await audit({ action: "portal.signature_link", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "signature_request", resourceId: r.id, metadata: { signerId: me.id }, meta: ctx.meta }, tx);
  });
  return { url: appUrl(`/assinar/${token}`) };
}
