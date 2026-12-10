import { db } from "@/lib/db/client";
import { explainMovement } from "@/lib/judicial/movement-explain";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility } from "./case.service";
import { sendToClient } from "./chat-send.service";

/**
 * Cliente informado: a cada movimentação relevante do tribunal (sentença, audiência, alvará, acordo…), o sistema deixa
 * pronta a mensagem para o cliente em português simples. Nada sai sozinho: uma pessoa revisa e aprova o envio.
 */

const LOOKBACK_DAYS = 30;
export const SILENT_DAYS = 60;
const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

export function clientUpdateText(i: { clientName: string; orgName: string; caseLabel: string; dateBr: string; plain: string; next: string | null }) {
  return `Olá, ${firstName(i.clientName)}! Aqui é da equipe do ${i.orgName}. Novidade no seu processo (${i.caseLabel}) em ${i.dateBr}: ${i.plain}${i.plain.endsWith(".") ? "" : "."} Estamos acompanhando e avisaremos sobre os próximos passos. Qualquer dúvida, é só responder esta mensagem.`;
}

/** Gera (uma vez por movimentação e cliente) as sugestões das movimentações recentes. Idempotente. */
export async function refreshClientUpdates(ctx: TenantContext, orgName: string, now: Date = new Date()): Promise<number> {
  assertCan(ctx, "cases:read");
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
  const events = await db.caseEvent.findMany({
    where: { organizationId: ctx.organizationId, kind: "COURT_MOVEMENT", occurredAt: { gte: since }, case: { deletedAt: null, parties: { some: { isOurClient: true, clientId: { not: null } } } } },
    orderBy: { occurredAt: "desc" },
    take: 500,
    select: { id: true, caseId: true, title: true, description: true, occurredAt: true, case: { select: { number: true, title: true, parties: { where: { isOurClient: true, clientId: { not: null } }, select: { clientId: true, client: { select: { name: true } } } } } } },
  });
  const fmt = new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short" });
  const rows: { organizationId: string; caseId: string; caseEventId: string; clientId: string; text: string }[] = [];
  for (const e of events) {
    const x = explainMovement(e.title, e.description);
    if (!x?.tellClient) continue;
    for (const p of e.case.parties) {
      if (!p.clientId || !p.client) continue;
      rows.push({ organizationId: ctx.organizationId, caseId: e.caseId, caseEventId: e.id, clientId: p.clientId, text: clientUpdateText({ clientName: p.client.name, orgName, caseLabel: e.case.number ?? e.case.title, dateBr: fmt.format(e.occurredAt), plain: x.client.charAt(0).toUpperCase() + x.client.slice(1), next: x.next }) });
    }
  }
  if (!rows.length) return 0;
  const r = await db.clientUpdate.createMany({ data: rows, skipDuplicates: true });
  return r.count;
}

export async function listPendingClientUpdates(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  const rows = await db.clientUpdate.findMany({ where: { organizationId: ctx.organizationId, status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 100 });
  if (!rows.length) return [];
  const [cases, clients, events] = await Promise.all([
    db.case.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.caseId))] }, organizationId: ctx.organizationId, ...caseVisibility(ctx) }, select: { id: true, number: true, title: true } }),
    db.client.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.clientId))] }, organizationId: ctx.organizationId }, select: { id: true, name: true, phone: true } }),
    db.caseEvent.findMany({ where: { id: { in: rows.map((r) => r.caseEventId) }, organizationId: ctx.organizationId }, select: { id: true, title: true, description: true, occurredAt: true } }),
  ]);
  const cm = new Map(cases.map((c) => [c.id, c]));
  const clm = new Map(clients.map((c) => [c.id, c]));
  const em = new Map(events.map((e) => [e.id, e]));
  return rows.filter((r) => cm.has(r.caseId)).map((r) => {
    const e = em.get(r.caseEventId);
    const x = e ? explainMovement(e.title, e.description) : null;
    return { id: r.id, text: r.text, createdAt: r.createdAt.toISOString(), case: cm.get(r.caseId)!, client: { id: r.clientId, name: clm.get(r.clientId)?.name ?? "—", hasPhone: Boolean(clm.get(r.clientId)?.phone) }, movement: e ? { title: e.title, occurredAt: e.occurredAt.toISOString(), plain: x?.plain ?? null } : null };
  });
}

async function pending(ctx: TenantContext, id: string) {
  const u = await db.clientUpdate.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!u) throw new NotFoundError("Mensagem não encontrada.");
  if (u.status !== "PENDING") throw new ConflictError("Esta mensagem já foi enviada ou dispensada.");
  return u;
}

/** Envia pelo WhatsApp do escritório (Meta ou QR) o texto revisado pela pessoa. */
export async function sendClientUpdate(ctx: TenantContext, id: string, text: string) {
  const u = await pending(ctx, id);
  const t = text.trim();
  if (t.length < 5 || t.length > 4000) throw new ValidationError("Escreva a mensagem (5 a 4.000 caracteres).", { text: ["Mensagem inválida."] });
  const r = await sendToClient(ctx, { clientId: u.clientId, caseId: u.caseId, text: t }, "case");
  await db.clientUpdate.update({ where: { id }, data: { status: "SENT", text: t, handledAt: new Date(), handledById: ctx.userId } });
  return r;
}

export async function dismissClientUpdate(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:write");
  await pending(ctx, id);
  await db.clientUpdate.update({ where: { id }, data: { status: "DISMISSED", handledAt: new Date(), handledById: ctx.userId } });
  await audit({ action: "client_update.dismiss", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client_update", resourceId: id, meta: ctx.meta });
}

/** Clientes com processo ativo que não recebem mensagem do escritório há mais de SILENT_DAYS dias (ou nunca). */
export async function silentClients(ctx: TenantContext, now: Date = new Date(), days = SILENT_DAYS) {
  assertCan(ctx, "clients:read");
  const parties = await db.caseParty.findMany({
    where: { isOurClient: true, clientId: { not: null }, case: { organizationId: ctx.organizationId, deletedAt: null, status: { not: "CLOSED" }, ...caseVisibility(ctx) } },
    select: { clientId: true, caseId: true },
  });
  const casesByClient = new Map<string, Set<string>>();
  for (const p of parties) casesByClient.set(p.clientId!, (casesByClient.get(p.clientId!) ?? new Set()).add(p.caseId));
  const ids = [...casesByClient.keys()];
  if (!ids.length) return [];
  const [clients, last] = await Promise.all([
    db.client.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, phone: true } }),
    db.$queryRaw<{ client_id: string; at: Date }[]>`
      SELECT c.client_id, max(m.created_at) AS at FROM whatsapp_messages m JOIN whatsapp_conversations c ON c.id = m.conversation_id
      WHERE c.organization_id = ${ctx.organizationId}::uuid AND c.client_id IS NOT NULL AND m.direction = 'OUT'
      GROUP BY c.client_id`,
  ]);
  const lastAt = new Map(last.map((r) => [r.client_id, r.at]));
  const cut = now.getTime() - days * 86_400_000;
  return clients
    .map((c) => ({ id: c.id, name: c.name, hasPhone: Boolean(c.phone), cases: casesByClient.get(c.id)?.size ?? 0, lastContactAt: lastAt.get(c.id)?.toISOString() ?? null }))
    .filter((c) => !c.lastContactAt || new Date(c.lastContactAt).getTime() < cut)
    .sort((a, b) => (a.lastContactAt ?? "").localeCompare(b.lastContactAt ?? ""))
    .slice(0, 200);
}
