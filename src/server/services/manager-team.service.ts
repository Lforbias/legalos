import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, diffDays, formatYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { conversationVisibility, conversationVisibilitySql, usersWithConversationAccess } from "./chat-visibility";
import { dayLabel, groupOf } from "./daily-manager.rules";
import { userNames } from "./members";
import { notify } from "./notification.service";
import { recordTaskEvent } from "./task-event";
import { addTaskComment, taskVisibility } from "./task.service";
import { resolveTenantContext } from "./tenant.service";
import { assignConversation } from "./whatsapp.service";

/**
 * Aba "Equipe" do gestor diário: quem deve o quê, lembrete ao responsável e redistribuição.
 * Calculado ao vivo, sem IA. Nada aqui envia mensagem ao cliente.
 */

const OPEN_TASK = ["TODO", "IN_PROGRESS", "WAITING"] as const;
const DONE_CHAT = ["RESOLVED", "CLOSED"];
const MAX_REASSIGN = 100;

export type TeamEntry = {
  /** `c:<conversa>` ou `t:<tarefa>`. */
  key: string;
  conversationId: string | null;
  taskIds: string[];
  name: string;
  href: string;
  ownerId: string | null;
  waitingDays: number | null;
  urgent: string | null;
  overdueTask: string | null;
  overdueFollowUp: string | null;
  reminded: string | null;
  /** Data (AAAA-MM-DD) do atraso mais antigo, para ordenar. */
  oldest: string;
};

export type TeamPerson = {
  id: string | null;
  name: string;
  paused: boolean;
  openConversations: number;
  openTasks: number;
  waiting: number;
  oldestWaitingDays: number | null;
  urgent: number;
  overdueTasks: number;
  overdueFollowUps: number;
  entries: TeamEntry[];
};

const localDay = (ctx: TenantContext, d: Date) => todayYmd(ctx.timezone, d);

async function teamMembers(ctx: TenantContext) {
  const rows = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, status: "ACTIVE", user: { disabledAt: null }, role: { permissions: { has: "whatsapp:read" } } },
    select: { user: { select: { id: true, name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return rows.map((r) => r.user);
}

export async function teamBoard(ctx: TenantContext, now = new Date()): Promise<{ people: TeamPerson[]; members: { id: string; name: string }[] }> {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx, "tasks:read");
  const org = ctx.organizationId;
  const today = localDay(ctx, now);
  const openConv: Prisma.WhatsappConversationWhereInput = { AND: [{ organizationId: org, serviceStatus: { notIn: DONE_CHAT }, NOT: { waId: { contains: "@g.us" } } }, conversationVisibility(ctx)] };

  // Desde quando o cliente espera: primeira mensagem dele depois da última resposta de uma pessoa (robô não conta).
  const waitingRows = await db.$queryRaw<{ id: string; since: Date }[]>`
    SELECT c.id, min(m.created_at) AS since
    FROM whatsapp_conversations c
    JOIN whatsapp_messages m ON m.conversation_id = c.id AND m.direction = 'IN' AND m.deleted_at IS NULL
    WHERE c.organization_id = ${org}::uuid AND c.wa_id NOT LIKE '%@g.us' AND c.service_status NOT IN ('RESOLVED', 'CLOSED')
      AND m.created_at > COALESCE((SELECT max(o.created_at) FROM whatsapp_messages o WHERE o.conversation_id = c.id AND o.direction = 'OUT' AND NOT o.automatic AND o.deleted_at IS NULL), '-infinity')
      ${conversationVisibilitySql(ctx)}
    GROUP BY c.id`;

  const [items, followUps, overdueTasks, loadConv, loadTask, paused, members] = await Promise.all([
    db.dailyManagerItem.findMany({
      where: { organizationId: org, createdAt: { gt: new Date(now.getTime() - 30 * 86_400_000) }, conversation: openConv },
      orderBy: { createdAt: "desc" },
      distinct: ["conversationId"],
      include: { conversation: { select: { lastInboundAt: true } } },
    }),
    db.whatsappFollowUp.findMany({ where: { organizationId: org, doneAt: null, dueAt: { lt: now }, conversation: openConv }, orderBy: { dueAt: "asc" }, take: 300 }),
    db.task.findMany({
      where: { AND: [{ organizationId: org, deletedAt: null, status: { in: [...OPEN_TASK] }, dueDate: { lt: ymdToDate(today) } }, taskVisibility(ctx)] },
      orderBy: { dueDate: "asc" }, take: 500, select: { id: true, title: true, dueDate: true, assigneeId: true },
    }),
    db.whatsappConversation.groupBy({ by: ["assignedToId"], where: openConv, _count: { _all: true } }),
    db.task.groupBy({ by: ["assigneeId"], where: { AND: [{ organizationId: org, deletedAt: null, status: { in: [...OPEN_TASK] } }, taskVisibility(ctx)] }, _count: { _all: true } }),
    db.whatsappAgent.findMany({ where: { organizationId: org, available: false }, select: { userId: true } }),
    teamMembers(ctx),
  ]);

  // Tarefas do gestor por conversa (de qualquer rodada), para mover junto e para não listar duas vezes.
  const links = await db.dailyManagerItem.findMany({
    where: { organizationId: org, taskId: { not: null }, OR: [{ conversationId: { in: [...waitingRows.map((w) => w.id), ...items.map((i) => i.conversationId), ...followUps.map((f) => f.conversationId)] } }, { taskId: { in: overdueTasks.map((t) => t.id) } }] },
    select: { taskId: true, conversationId: true },
  });
  const convIds = [...new Set([...waitingRows.map((w) => w.id), ...items.map((i) => i.conversationId), ...followUps.map((f) => f.conversationId), ...links.map((l) => l.conversationId)])];
  const convs = new Map(
    (await db.whatsappConversation.findMany({
      where: { AND: [{ id: { in: convIds } }, openConv] },
      select: { id: true, waId: true, contactName: true, assignedToId: true, client: { select: { name: true } } },
    })).map((c) => [c.id, c]),
  );
  // Conversa fora do alcance (sigilo) esconde também a tarefa dela.
  const hidden = new Set(
    (await db.whatsappConversation.findMany({ where: { organizationId: org, id: { in: links.map((l) => l.conversationId) }, NOT: conversationVisibility(ctx) }, select: { id: true } })).map((c) => c.id),
  );
  if (can(ctx, "organization:manage")) hidden.clear(); // `NOT: {}` não filtra nada no Prisma
  const hiddenTasks = new Set(links.filter((l) => hidden.has(l.conversationId)).map((l) => l.taskId!));
  const openLinked = new Map(
    (await db.task.findMany({ where: { AND: [{ organizationId: org, deletedAt: null, status: { in: [...OPEN_TASK] }, id: { in: links.map((l) => l.taskId!) } }, taskVisibility(ctx)] }, select: { id: true, assigneeId: true } })).map((t) => [t.id, t.assigneeId]),
  );
  const tasksOf = new Map<string, Set<string>>();
  const convOfTask = new Map<string, string>();
  for (const l of links) {
    if (!openLinked.has(l.taskId!)) continue;
    (tasksOf.get(l.conversationId) ?? tasksOf.set(l.conversationId, new Set()).get(l.conversationId)!).add(l.taskId!);
    if (convs.has(l.conversationId)) convOfTask.set(l.taskId!, l.conversationId);
  }

  const entries = new Map<string, TeamEntry>();
  const convEntry = (id: string): TeamEntry | null => {
    const c = convs.get(id);
    if (!c) return null;
    const key = `c:${id}`;
    let e = entries.get(key);
    if (!e) {
      const taskIds = [...(tasksOf.get(id) ?? [])];
      e = {
        key, conversationId: id, taskIds, name: c.client?.name ?? c.contactName ?? c.waId, href: `/atendimento?c=${id}`,
        ownerId: c.assignedToId ?? taskIds.map((t) => openLinked.get(t)).find(Boolean) ?? null,
        waitingDays: null, urgent: null, overdueTask: null, overdueFollowUp: null, reminded: null, oldest: today,
      };
      entries.set(key, e);
    }
    return e;
  };
  const older = (e: TeamEntry, day: string) => { if (day < e.oldest) e.oldest = day; };

  const itemOf = new Map(items.map((i) => [i.conversationId, i]));
  for (const w of waitingRows) {
    const item = itemOf.get(w.id);
    // "Resolvido" no gestor vale até o cliente escrever de novo.
    const inbound = item?.conversation.lastInboundAt;
    if (item?.resolvedAt && !(inbound && inbound > item.resolvedAt)) continue;
    const e = convEntry(w.id);
    if (!e) continue;
    e.waitingDays = Math.max(0, Math.floor((now.getTime() - w.since.getTime()) / 86_400_000));
    older(e, localDay(ctx, w.since));
  }
  for (const i of items) {
    if (i.resolvedAt || (i.taskId && !openLinked.has(i.taskId))) continue;
    const critical = i.criticalDate && dateToYmd(i.criticalDate) >= today ? dateToYmd(i.criticalDate) : null;
    const group = groupOf(today, { pendingOf: i.pendingOf, exception: i.exception, critical, taskId: i.taskId, unsavedFiles: 0, archiveHint: false, note: null, newMessage: false });
    if (group !== "urgent") continue;
    const e = convEntry(i.conversationId);
    if (e) e.urgent = i.exception ?? `${i.criticalLabel ?? "Data"}: ${dayLabel(critical!)}`;
  }
  for (const f of followUps) {
    const e = convEntry(f.conversationId);
    if (!e || e.overdueFollowUp) continue;
    const day = localDay(ctx, f.dueAt);
    e.overdueFollowUp = `${f.note} (${formatYmd(day)})`;
    e.ownerId ??= f.assigneeId;
    older(e, day);
  }
  for (const t of overdueTasks) {
    if (hiddenTasks.has(t.id)) continue;
    const convId = convOfTask.get(t.id);
    let e = convId ? convEntry(convId) : null;
    if (!e) {
      e = { key: `t:${t.id}`, conversationId: null, taskIds: [t.id], name: t.title, href: `/tarefas/${t.id}`, ownerId: t.assigneeId, waitingDays: null, urgent: null, overdueTask: null, overdueFollowUp: null, reminded: null, oldest: today };
      entries.set(e.key, e);
    } else if (!convs.get(convId!)!.assignedToId) e.ownerId = t.assigneeId ?? e.ownerId;
    const day = dateToYmd(t.dueDate!);
    e.overdueTask ??= `${t.title} (venceu em ${formatYmd(day)})`;
    older(e, day);
  }

  await markReminded(ctx, [...entries.values()], today);

  const names = await userNames(ctx, [...entries.values()].map((e) => e.ownerId));
  const off = new Set(paused.map((p) => p.userId));
  const convLoad = new Map(loadConv.map((r) => [r.assignedToId, r._count._all]));
  const taskLoad = new Map(loadTask.map((r) => [r.assigneeId, r._count._all]));
  const person = (id: string | null, name: string): TeamPerson => ({
    id, name, paused: !!id && off.has(id), openConversations: convLoad.get(id) ?? 0, openTasks: taskLoad.get(id) ?? 0,
    waiting: 0, oldestWaitingDays: null, urgent: 0, overdueTasks: 0, overdueFollowUps: 0, entries: [],
  });
  const people = new Map<string | null, TeamPerson>(members.map((m) => [m.id, person(m.id, m.name)]));
  people.set(null, person(null, "Sem dono"));
  const rank = (a: TeamEntry, b: TeamEntry) => Number(!!b.urgent) - Number(!!a.urgent) || a.oldest.localeCompare(b.oldest) || a.name.localeCompare(b.name, "pt-BR");
  for (const e of [...entries.values()].sort(rank)) {
    let p = people.get(e.ownerId);
    if (!p) people.set(e.ownerId, (p = person(e.ownerId, names.get(e.ownerId!) ?? "Usuário removido")));
    p.entries.push(e);
    if (e.waitingDays !== null) { p.waiting++; p.oldestWaitingDays = Math.max(p.oldestWaitingDays ?? 0, e.waitingDays); }
    if (e.urgent) p.urgent++;
    if (e.overdueTask) p.overdueTasks++;
    if (e.overdueFollowUp) p.overdueFollowUps++;
  }
  // Primeiro quem tem o atraso mais grave; quem não deve nada vai para o fim.
  const worst = (p: TeamPerson) => p.entries.reduce((d, e) => (e.oldest < d ? e.oldest : d), "9999");
  return {
    people: [...people.values()]
      .filter((p) => p.id !== null || p.entries.length)
      .sort((a, b) => b.urgent - a.urgent || worst(a).localeCompare(worst(b)) || a.name.localeCompare(b.name, "pt-BR")),
    members,
  };
}

const REMIND = "daily_manager.remind";
const resourceOf = (e: TeamEntry) => e.key.slice(2);

async function markReminded(ctx: TenantContext, entries: TeamEntry[], today: string) {
  if (!entries.length) return;
  const logs = await db.auditLog.findMany({
    where: { organizationId: ctx.organizationId, action: REMIND, resourceId: { in: entries.map(resourceOf) } },
    orderBy: { createdAt: "desc" },
    select: { resourceId: true, userId: true, metadata: true },
    take: 2000,
  });
  const names = await userNames(ctx, logs.map((l) => l.userId));
  for (const e of entries) {
    const last = logs.find((l) => l.resourceId === resourceOf(e));
    const day = (last?.metadata as { day?: string } | null)?.day;
    if (!day || diffDays(today, day) < -7) continue;
    const who = names.get(last!.userId ?? "") ?? "coordenação";
    e.reminded = day === today ? `lembrado hoje por ${who}` : day === addDays(today, -1) ? "lembrado ontem, segue parado" : `lembrado em ${formatYmd(day)}, segue parado`;
  }
}

/** A pessoa consegue ver a conversa e as tarefas desta pendência? */
async function canSee(target: TenantContext, e: TeamEntry): Promise<boolean> {
  if (e.conversationId && !(await usersWithConversationAccess(target.organizationId, e.conversationId, [target.userId])).length) return false;
  if (!e.taskIds.length) return true;
  if (!can(target, "tasks:read")) return false;
  const visible = await db.task.count({ where: { AND: [{ organizationId: target.organizationId, id: { in: e.taskIds } }, taskVisibility(target)] } });
  return visible === e.taskIds.length;
}

async function targetContext(ctx: TenantContext, userId: string) {
  const target = await resolveTenantContext(userId, ctx.organizationId);
  if (!target || !can(target, "whatsapp:read")) throw new ValidationError("Essa pessoa não tem acesso ao atendimento por WhatsApp.");
  return target;
}

/** Aviso interno (e comentário na tarefa) para o responsável. No máximo um por pendência por dia. */
export async function remindOwner(ctx: TenantContext, personId: string, keys?: string[], note = "", now = new Date()): Promise<{ reminded: number; skipped: number }> {
  assertCan(ctx, "whatsapp:manage");
  if (personId === ctx.userId) throw new ValidationError("Essas pendências são suas.");
  const text = note.trim().slice(0, 200);
  const person = (await teamBoard(ctx, now)).people.find((p) => p.id === personId);
  const chosen = (person?.entries ?? []).filter((e) => !keys || keys.includes(e.key));
  if (!chosen.length) throw new ValidationError("Nada pendente para lembrar.");
  const target = await targetContext(ctx, personId);
  const today = localDay(ctx, now);
  const allowed: TeamEntry[] = [];
  for (const e of chosen) if (!e.reminded?.startsWith("lembrado hoje") && (await canSee(target, e))) allowed.push(e);
  if (!allowed.length) throw new ConflictError("Já foi lembrado hoje, ou a pessoa não tem acesso a essas pendências.");

  // O comentário na tarefa já avisa o responsável dela: o aviso separado fica para o resto.
  const rest: TeamEntry[] = [];
  for (const e of allowed) {
    let told = false;
    if (e.taskIds.length && can(ctx, "tasks:write")) {
      const task = await db.task.findFirst({ where: { organizationId: ctx.organizationId, id: { in: e.taskIds }, deletedAt: null }, orderBy: { dueDate: "asc" }, select: { id: true, assigneeId: true } });
      if (task) {
        await addTaskComment(ctx, task.id, { body: `Lembrete da coordenação.${text ? ` ${text}` : ""}` });
        told = task.assigneeId === personId;
      }
    }
    if (!told) rest.push(e);
    await audit({ action: REMIND, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "daily_manager", resourceId: resourceOf(e), metadata: { to: personId, day: today }, meta: ctx.meta });
  }
  if (rest.length) {
    const one = rest.length === 1 ? rest[0]! : null;
    const oldest = rest.reduce((d, e) => (e.oldest < d ? e.oldest : d), today);
    const days = diffDays(today, oldest);
    await notify({
      organizationId: ctx.organizationId,
      userId: personId,
      kind: REMIND,
      title: one ? `Lembrete da coordenação: ${one.name}` : `Lembrete da coordenação: você tem ${rest.length} pendências${days > 0 ? `, a mais antiga há ${days} dia(s)` : ""}`,
      body: text || null,
      link: one ? one.href : "/atendimento",
      dedupeKey: `gestor.remind:${personId}:${today}:${one ? one.key : `${rest[0]!.key}:${rest.length}`}`,
    });
  }
  return { reminded: allowed.length, skipped: chosen.length - allowed.length };
}

/** Passa uma ou várias pendências para outra pessoa: conversa, tarefas, retornos vencidos e item do gestor juntos. */
export async function reassignEntries(ctx: TenantContext, keys: string[], toUserId: string, now = new Date()): Promise<{ moved: number; skipped: { name: string; reason: string }[] }> {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "tasks:write");
  if (!keys.length) throw new ValidationError("Marque ao menos uma pendência.");
  if (keys.length > MAX_REASSIGN) throw new ValidationError(`Mova no máximo ${MAX_REASSIGN} por vez.`);
  const target = await targetContext(ctx, toUserId);
  const org = ctx.organizationId;
  const entries = new Map((await teamBoard(ctx, now)).people.flatMap((p) => p.entries).map((e) => [e.key, e]));
  const toName = (await userNames(ctx, [toUserId])).get(toUserId) ?? "outro usuário";
  const skipped: { name: string; reason: string }[] = [];
  let moved = 0;
  for (const key of new Set(keys)) {
    const e = entries.get(key);
    if (!e) { skipped.push({ name: "Pendência", reason: "não está mais na lista" }); continue; }
    if (!(await canSee(target, e))) { skipped.push({ name: e.name, reason: "a pessoa não tem acesso (processo sigiloso ou sem permissão)" }); continue; }
    try {
      if (e.conversationId) await assignConversation(ctx, e.conversationId, toUserId);
      const tasks = await db.task.findMany({ where: { organizationId: org, id: { in: e.taskIds }, deletedAt: null, status: { in: [...OPEN_TASK] } }, select: { id: true, title: true, assigneeId: true } });
      const names = await userNames(ctx, tasks.map((t) => t.assigneeId));
      for (const t of tasks) {
        if (t.assigneeId === toUserId) continue;
        await db.$transaction(async (tx) => {
          await tx.task.updateMany({ where: { id: t.id, organizationId: org }, data: { assigneeId: toUserId } });
          await recordTaskEvent(tx, ctx, t.id, "update", `Responsável: ${(t.assigneeId && names.get(t.assigneeId)) || "ninguém"} → ${toName}`);
          await audit({ action: "task.update", organizationId: org, userId: ctx.userId, resourceType: "task", resourceId: t.id, meta: ctx.meta }, tx);
        });
        if (toUserId !== ctx.userId) await notify({ organizationId: org, userId: toUserId, kind: "task.assigned", title: `Nova tarefa para você: ${t.title}`, link: `/tarefas/${t.id}`, dedupeKey: `task-assigned:${t.id}:${toUserId}` });
      }
      if (e.conversationId) await db.whatsappFollowUp.updateMany({ where: { organizationId: org, conversationId: e.conversationId, doneAt: null, dueAt: { lt: now } }, data: { assigneeId: toUserId } });
      await db.dailyManagerItem.updateMany({ where: { organizationId: org, ...(e.conversationId ? { conversationId: e.conversationId } : { taskId: { in: e.taskIds } }) }, data: { assigneeId: toUserId } });
      await audit({ action: "daily_manager.reassign", organizationId: org, userId: ctx.userId, resourceType: "daily_manager", resourceId: resourceOf(e), metadata: { from: e.ownerId, to: toUserId }, meta: ctx.meta });
      moved++;
    } catch (err) {
      if (!(err instanceof ValidationError || err instanceof ConflictError)) throw err;
      skipped.push({ name: e.name, reason: err.message });
    }
  }
  return { moved, skipped };
}
