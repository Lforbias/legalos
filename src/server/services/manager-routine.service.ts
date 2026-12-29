import { db } from "@/lib/db/client";
import { formatDateTime } from "@/lib/dates/format";
import { addDays, dateToYmd, formatYmd, isYmd, todayYmd } from "@/lib/dates/ymd";
import { zonedToUtc } from "@/lib/dates/zoned";
import { ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { addFollowUp } from "./chat-extras.service";
import { conversationVisibility, usersWithConversationAccess } from "./chat-visibility";
import { dailyManagerReport } from "./daily-manager.service";
import { maskSecrets, type Group } from "./daily-manager.rules";
import { listActiveMembers } from "./members";

/** Aba "Rotina" do gestor: relatório do dia, retornos combinados e histórico das rodadas. Sem IA; nada é enviado. */

const GROUPS: [Group, string][] = [["urgent", "Urgente"], ["reply", "Responder"], ["chase", "Cobrar o cliente"], ["check", "Conferir"], ["waiting", "Aguardando o cliente"]];
const NOBODY = "Sem responsável";

export async function routineOverview(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "whatsapp:manage");
  const org = ctx.organizationId;
  const report = await dailyManagerReport(ctx, now);
  const items = report?.items ?? [];
  const today = todayYmd(ctx.timezone, now);
  const [members, followUps, resolvedRows] = await Promise.all([
    listActiveMembers(ctx),
    db.whatsappFollowUp.findMany({
      where: { organizationId: org, doneAt: null, conversation: conversationVisibility(ctx) },
      orderBy: { dueAt: "asc" },
      take: 200,
      select: { id: true, conversationId: true, dueAt: true, note: true, assigneeId: true, conversation: { select: { contactName: true, waId: true, client: { select: { name: true } } } } },
    }),
    db.dailyManagerItem.findMany({
      where: { organizationId: org, resolvedAt: { gte: new Date(now.getTime() - 2 * 86_400_000) }, conversation: conversationVisibility(ctx) },
      orderBy: { resolvedAt: "desc" },
      select: { conversationId: true, resolvedAt: true, resolvedById: true, conversation: { select: { contactName: true, waId: true, client: { select: { name: true } } } } },
    }),
  ]);
  const names = new Map(members.map((m) => [m.id, m.name]));
  const nameOf = (c: { contactName: string | null; waId: string; client: { name: string } | null }) => c.client?.name ?? c.contactName ?? c.waId;

  const returns = followUps.map((f) => {
    const day = todayYmd(ctx.timezone, f.dueAt);
    return {
      id: f.id, conversationId: f.conversationId, name: nameOf(f.conversation), note: f.note,
      due: formatDateTime(f.dueAt, ctx.timezone), assignee: (f.assigneeId && names.get(f.assigneeId)) || NOBODY,
      when: day < today ? ("late" as const) : day === today ? ("today" as const) : ("next" as const),
    };
  });

  const pending = items.filter((i) => i.group !== "waiting").map((i) => ({
    id: i.id, conversationId: i.conversationId, name: i.name, group: i.group, assignee: i.assignee ?? NOBODY,
  }));

  const seen = new Set<string>();
  const resolved = resolvedRows
    .filter((r) => todayYmd(ctx.timezone, r.resolvedAt!) === today && !seen.has(r.conversationId) && !!seen.add(r.conversationId))
    .map((r) => ({ name: nameOf(r.conversation), by: (r.resolvedById && names.get(r.resolvedById)) || "Sistema (tarefa concluída)" }));

  // Texto puro para copiar: sem resumo nem sugestão, e com senha/conta mascaradas.
  const lines = [`RELATÓRIO DO DIA — ${formatYmd(today)}`, ""];
  lines.push("PENDÊNCIAS", ...GROUPS.map(([key, label]) => `- ${label}: ${items.filter((i) => i.group === key).length}`), "");

  const waiting = items.filter((i) => i.waitingDays !== null).sort((a, b) => b.waitingDays! - a.waitingDays!);
  lines.push("CLIENTES SEM RESPOSTA, POR RESPONSÁVEL");
  for (const person of [...new Set(waiting.map((i) => i.assignee ?? NOBODY))].sort()) {
    lines.push(`${person}:`, ...waiting.filter((i) => (i.assignee ?? NOBODY) === person).map((i) => `- ${i.name} — desde ${i.since} (${i.waitingDays === 0 ? "hoje" : `${i.waitingDays} dia(s)`})`));
  }
  if (!waiting.length) lines.push("- Nenhum.");

  const soon = items.filter((i) => i.critical && i.critical <= addDays(today, 3)).sort((a, b) => a.critical!.localeCompare(b.critical!));
  lines.push("", "PRAZOS E COMPROMISSOS EM ATÉ 3 DIAS", ...soon.map((i) => `- ${formatYmd(i.critical!)} — ${i.deadline!.label} — ${i.name} (${i.assignee ?? NOBODY})`));
  if (!soon.length) lines.push("- Nenhum.");

  const orphans = items.filter((i) => !i.assignee && i.group !== "waiting");
  lines.push("", "SEM RESPONSÁVEL", ...orphans.map((i) => `- ${i.name}`));
  if (!orphans.length) lines.push("- Nenhum.");

  lines.push("", `RESOLVIDOS HOJE (${resolved.length})`, ...resolved.map((r) => `- ${r.name} — ${r.by}`));
  if (!resolved.length) lines.push("- Nenhum.");
  lines.push("", "Considera somente as conversas que quem gerou o relatório pode ver.");

  return { text: maskSecrets(lines.join("\n")), returns, pending, members: members.map((m) => ({ id: m.id, name: m.name })), today };
}

/** Marca "retomar em tal dia" (lembrete interno, 9h) para uma ou várias pendências. */
export async function postponeItems(ctx: TenantContext, input: { itemIds: string[]; day: string; note?: string; assigneeId?: string | null }, now = new Date()) {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx, "whatsapp:write");
  const ids = [...new Set(input.itemIds)];
  if (!ids.length) throw new ValidationError("Marque ao menos uma pendência.");
  if (ids.length > 100) throw new ValidationError("No máximo 100 pendências por vez.");
  if (!isYmd(input.day) || input.day <= todayYmd(ctx.timezone, now)) throw new ValidationError("Escolha um dia a partir de amanhã.");
  const note = input.note?.trim() || "Retomar esta pendência.";
  const assigneeId = input.assigneeId || ctx.userId;
  const dueAt = zonedToUtc(input.day, "09:00", ctx.timezone);
  const items = new Map(((await dailyManagerReport(ctx, now))?.items ?? []).map((i) => [i.id, i]));

  let done = 0;
  const skipped: string[] = [];
  for (const id of ids) {
    const item = items.get(id);
    if (!item) { skipped.push("Uma pendência saiu da lista."); continue; }
    if (ids.length > 1 && item.group === "urgent") { skipped.push(`${item.name}: urgente, adie separadamente.`); continue; }
    if (!(await usersWithConversationAccess(ctx.organizationId, item.conversationId, [assigneeId])).length) { skipped.push(`${item.name}: a pessoa escolhida não tem acesso à conversa.`); continue; }
    if (await db.whatsappFollowUp.count({ where: { organizationId: ctx.organizationId, conversationId: item.conversationId, doneAt: null, dueAt } })) { skipped.push(`${item.name}: já tem retorno nesse dia.`); continue; }
    try {
      await addFollowUp(ctx, item.conversationId, { dueAt, note, assigneeId });
      done++;
    } catch (e) {
      skipped.push(`${item.name}: ${e instanceof Error ? e.message : "não foi possível salvar."}`);
    }
  }
  return { done, skipped };
}

/** Rodadas dos últimos 30 dias, com as pendências que cada uma apontou (só o que a pessoa pode ver). */
export async function runHistory(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "whatsapp:manage");
  const org = ctx.organizationId;
  const runs = await db.dailyManagerRun.findMany({
    where: { organizationId: org, startedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } },
    orderBy: { startedAt: "desc" },
    take: 60,
  });
  const items = await db.dailyManagerItem.findMany({
    where: { organizationId: org, runId: { in: runs.map((r) => r.id) }, conversation: conversationVisibility(ctx), OR: [{ pendingOf: "OFFICE" }, { exception: { not: null } }] },
    orderBy: [{ criticalDate: "asc" }, { createdAt: "asc" }],
    select: { id: true, runId: true, criticalDate: true, resolvedAt: true, conversation: { select: { contactName: true, waId: true, client: { select: { name: true } } } } },
  });
  return runs.map((r) => {
    const own = items.filter((i) => i.runId === r.id);
    return {
      id: r.id, startedAt: formatDateTime(r.startedAt, ctx.timezone), status: r.status, analyzed: r.done, total: r.total, failed: r.failed, error: r.error,
      resolved: own.filter((i) => i.resolvedAt).length,
      items: own.map((i) => ({
        id: i.id, name: i.conversation.client?.name ?? i.conversation.contactName ?? i.conversation.waId,
        date: i.criticalDate ? formatYmd(dateToYmd(i.criticalDate)) : null, resolved: !!i.resolvedAt,
      })),
    };
  });
}
