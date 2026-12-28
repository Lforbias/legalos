/** "Linha completa" do cliente: todos os processos dele, o que ainda não tem processo e as conversas. */
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { consolidatedHistory, type HistoryItem } from "./case-extras.service";
import { caseVisibility } from "./case.service";
import { documentVisibilityWhere } from "./document.service";
import { emailForClient } from "./email-links.service";
import { whatsappForClient } from "./history-whatsapp.service";

const PER_CASE = 100;
const MAX_CASES = 40;
const MAX_PAST = 300;

export async function clientTimeline(ctx: TenantContext, clientId: string): Promise<{ items: HistoryItem[]; pending: number }> {
  assertCan(ctx, "clients:read");
  const org = ctx.organizationId;
  if (!(await db.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");

  const cases = can(ctx, "cases:read")
    ? await db.case.findMany({ where: { AND: [{ organizationId: org, deletedAt: null, parties: { some: { clientId } } }, caseVisibility(ctx)] }, select: { id: true, title: true }, orderBy: { updatedAt: "desc" }, take: MAX_CASES })
    : [];
  const items: HistoryItem[] = [];
  for (const c of cases) items.push(...(await consolidatedHistory(ctx, c.id, PER_CASE, { complete: true, conversations: false })).map((i) => ({ ...i, caseTitle: c.title })));

  // o que é do cliente e ainda não tem processo
  const loose = { organizationId: org, clientId, caseId: null, deletedAt: null };
  const now = new Date();
  if (can(ctx, "deadlines:read") || can(ctx, "tasks:read"))
    for (const r of await db.agendaEvent.findMany({ where: loose, orderBy: { startsAt: "desc" }, take: PER_CASE }))
      items.push({ at: r.startsAt.toISOString(), source: r.kind === "HEARING" ? "Audiência" : "Compromisso", title: r.title, href: `/agenda/${r.id}`, origin: r.kind === "HEARING" ? "troca" : "escritorio", upcoming: r.startsAt > now && r.status !== "DONE" && r.status !== "CANCELED" });
  if (can(ctx, "tasks:read"))
    for (const r of await db.task.findMany({ where: loose, orderBy: { createdAt: "desc" }, take: PER_CASE }))
      items.push({ at: r.createdAt.toISOString(), source: "Tarefa", title: r.title, href: `/tarefas/${r.id}`, origin: "escritorio" });
  if (can(ctx, "documents:read"))
    for (const r of await db.document.findMany({ where: { AND: [loose, documentVisibilityWhere(ctx) ?? {}] }, orderBy: { createdAt: "desc" }, take: PER_CASE }))
      items.push({ at: r.createdAt.toISOString(), source: "Documento", title: r.name, documentId: r.id, origin: "escritorio" });
  if (can(ctx, "ai:use"))
    for (const r of await db.serviceSession.findMany({ where: { organizationId: org, clientId, caseId: null, ...(ctx.isOwner ? {} : { createdById: ctx.userId }) }, orderBy: { createdAt: "desc" }, take: PER_CASE }))
      items.push({ at: r.createdAt.toISOString(), source: "Atendimento", title: r.title, detail: r.summary ?? undefined, href: `/copiloto/${r.id}`, origin: "cliente" });

  const [chat, mail] = await Promise.all([whatsappForClient(ctx, clientId), emailForClient(ctx, clientId)]);
  items.push(...[...chat.entries, ...mail.entries].map((e) => ({ ...e, origin: "cliente" as const })));

  const sorted = items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { items: [...sorted.filter((i) => i.upcoming), ...sorted.filter((i) => !i.upcoming).slice(0, MAX_PAST)], pending: chat.pending + mail.pending };
}
