import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { normalizeWaId, waIdVariants } from "@/lib/whatsapp/phone";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible } from "./case.service";
import { chatContactBlocked } from "./chat-contact-control.service";
import { clientMessageTarget, sendToClient, type ClientMessageTarget } from "./chat-send.service";

/**
 * Cobrança, pelo WhatsApp, da pendência que o cliente ainda não resolveu. NADA sai sozinho: a tela mostra o texto pronto,
 * a pessoa revisa e clica. A "última cobrança" vem da auditoria, gravada só quando a mensagem saiu de fato.
 */
const ACTION = "portal.pending_charge";
const OPTED_OUT = "O cliente pediu para não receber mensagens.";

export type PendingCharge = {
  /** Só em pendência aberta, para quem pode enviar mensagem e enxerga o processo dela. */
  target: ClientMessageTarget | null;
  lastAt: Date | null;
  lastBy: string | null;
};

export function pendingChargeText(i: { clientName: string; orgName: string; title: string; dueDate: Date | null }) {
  const due = i.dueDate ? ` (prazo: ${i.dueDate.toISOString().slice(0, 10).split("-").reverse().join("/")})` : "";
  return `Olá, ${i.clientName.trim().split(/\s+/)[0]}! Aqui é da equipe do ${i.orgName}. Ainda estamos aguardando: "${i.title}"${due}. Se você já resolveu, é só nos avisar. Qualquer dúvida, responda esta mensagem.`;
}

/** Pediu para parar de receber, ou o contato está bloqueado no número do escritório. */
export async function refusal(organizationId: string, phone: string | null): Promise<string | null> {
  const waId = phone ? normalizeWaId(phone) : null;
  if (!waId) return null; // telefone inválido já é explicado pelo envio
  const variants = waIdVariants(waId);
  if (await db.whatsappBillingOptout.findFirst({ where: { organizationId, waId: { in: variants } }, select: { waId: true } })) return OPTED_OUT;
  const account = await db.whatsappAccount.findFirst({ where: { organizationId, isPrimary: true }, select: { id: true } });
  if (account) for (const v of variants) if (await chatContactBlocked(organizationId, account.id, v)) return "Este contato está bloqueado no atendimento.";
  return null;
}

const caseHidden = (ctx: TenantContext, caseId: string) =>
  assertCaseVisible(ctx, caseId).then(() => false, (e) => { if (e instanceof NotFoundError) return true; throw e; });

export async function pendingCharges(ctx: TenantContext, clientId: string, orgName: string): Promise<Map<string, PendingCharge>> {
  assertCan(ctx, "clients:read");
  const rows = await db.clientPending.findMany({ where: { organizationId: ctx.organizationId, clientId, status: { not: "CANCELED" } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 100, select: { id: true, title: true, dueDate: true, status: true, caseId: true } });
  const out = new Map<string, PendingCharge>();
  if (!rows.length) return out;
  const [logs, base, client] = await Promise.all([
    db.auditLog.findMany({ where: { organizationId: ctx.organizationId, action: ACTION, resourceId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: "desc" }, distinct: ["resourceId"], select: { resourceId: true, createdAt: true, user: { select: { name: true } } } }),
    clientMessageTarget(ctx, clientId, orgName),
    db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { phone: true } }),
  ]);
  const why = base ? (base.blockedReason ?? (await refusal(ctx.organizationId, client?.phone ?? null))) : null;
  const last = new Map(logs.map((l) => [l.resourceId!, l]));
  for (const r of rows) {
    const chargeable = base && r.status === "OPEN" && !(r.caseId && (await caseHidden(ctx, r.caseId)));
    out.set(r.id, {
      target: chargeable ? { ...base, blockedReason: why, suggested: pendingChargeText({ clientName: base.name, orgName, title: r.title, dueDate: r.dueDate }) } : null,
      lastAt: last.get(r.id)?.createdAt ?? null,
      lastBy: last.get(r.id)?.user?.name ?? null,
    });
  }
  return out;
}

export async function chargePending(ctx: TenantContext, pendingId: string, text: string) {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "clients:read");
  const p = await db.clientPending.findFirst({ where: { id: pendingId, organizationId: ctx.organizationId }, select: { id: true, clientId: true, caseId: true, status: true } });
  if (!p) throw new NotFoundError("Pendência não encontrada.");
  if (p.status !== "OPEN") throw new ConflictError("Esta pendência não está mais aberta. Atualize a página.");
  if (p.caseId) await assertCaseVisible(ctx, p.caseId);
  const client = await db.client.findFirst({ where: { id: p.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { phone: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const why = await refusal(ctx.organizationId, client.phone);
  if (why) throw new ConflictError(why);
  const r = await sendToClient(ctx, { clientId: p.clientId, caseId: p.caseId, text }, "pending");
  if (r.status !== "FAILED") await audit({ action: ACTION, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client_pending", resourceId: p.id, meta: ctx.meta });
  return r;
}
