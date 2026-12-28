import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, diffDays, isYmd, todayYmd } from "@/lib/dates/ymd";
import { utcToZoned, zonedToUtc } from "@/lib/dates/zoned";
import { ValidationError } from "@/lib/permissions/check";
import { can, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";
import { userNames } from "./members";
import { changeTaskStatus } from "./task.service";
import { fulfillDeadline, cancelDeadline } from "./deadline.service";
import { canEditEvent, changeEventStatus } from "./agenda.service";
import { activityCaseSelect, activityClient, activityClientSelect } from "./activity-client";

export const ACTIVITY_KINDS = ["TASK", "EVENT", "DEADLINE"] as const;
export type ActivityKind = typeof ACTIVITY_KINDS[number];
/** Tipos do filtro da Agenda: a audiência é um compromisso do tipo HEARING, mostrada à parte como no Astrea. */
export const ACTIVITY_TYPES = ["TASK", "DEADLINE", "HEARING", "EVENT"] as const;
export type ActivityType = typeof ACTIVITY_TYPES[number];
export const ACTIVITY_STATUS_FILTERS = ["open", "done", "canceled", "all"] as const;
export type ActivityStatusFilter = typeof ACTIVITY_STATUS_FILTERS[number];
export const activityFilterSchema = z.object({ from: z.string().refine(isYmd).optional(), to: z.string().refine(isYmd).optional(), kind: z.enum(ACTIVITY_KINDS).optional(), types: z.array(z.enum(ACTIVITY_TYPES)).optional(), status: z.enum(ACTIVITY_STATUS_FILTERS).optional(), openEnded: z.boolean().default(false), limit: z.number().int().min(1).max(1000).default(300), assigneeId: z.uuid().optional(), q: z.string().trim().max(100).optional(), includeClosed: z.boolean().default(false), caseId: z.uuid().optional(), clientId: z.uuid().optional() }).refine(v => !v.from || !v.to || (v.from <= v.to && diffDays(v.to, v.from) <= 366), "Escolha um intervalo de até 366 dias.");
export type ActivityFilter = z.input<typeof activityFilterSchema>;
export type Activity = { id: string; kind: ActivityKind; title: string; date: string | null; time: string | null; status: "TODO" | "IN_PROGRESS" | "WAITING" | "DONE" | "CANCELED"; originalStatus: string; href: string; assigneeId: string | null; assigneeName: string | null; caseId: string | null; caseTitle: string | null; canWrite: boolean; hearing?: boolean; /** Compromisso cujo horário já chegou. */ started?: boolean; clientName?: string | null; clientPhone?: string | null };

/** Projeção dos registros originais: nenhuma cópia de tarefa, prazo ou compromisso é criada. */
/** Opções das telas (não fazem parte do filtro público das ferramentas): página, ordem, só sem data e teto de itens. */
export type ActivityPage = { offset?: number; desc?: boolean; undated?: boolean; take?: number; /** Traz o nome do cliente (e o telefone, nas reuniões). Só para as telas; exige `clients:read`. */ withClient?: boolean; /** Busca das telas: título, processo ou (com `clients:read`) cliente. */ search?: string };

export async function listActivities(ctx: TenantContext, raw: ActivityFilter = {}, page: ActivityPage = {}) {
  const f = activityFilterSchema.parse(raw);
  const org = ctx.organizationId;
  const cv: Prisma.CaseWhereInput = { AND: [{ organizationId: org, deletedAt: null }, caseVisibility(ctx)] };
  const visible = { OR: [{ caseId: null }, { case: cv }] };
  const status = f.status ?? (f.includeClosed ? "all" : "open");
  const types = f.types?.length ? f.types : f.kind === "EVENT" ? ["EVENT", "HEARING"] as ActivityType[] : f.kind ? [f.kind] : [...ACTIVITY_TYPES];
  const wantsHearing = types.includes("HEARING"), wantsEvent = types.includes("EVENT");
  const taskStatus = { open: ["TODO", "IN_PROGRESS", "WAITING"], done: ["DONE"], canceled: ["CANCELED"], all: null }[status] as Array<"TODO" | "IN_PROGRESS" | "WAITING" | "DONE" | "CANCELED"> | null;
  const deadlineStatus = { open: ["DRAFT", "VALIDATED"], done: ["FULFILLED"], canceled: ["CANCELED"], all: null }[status] as Array<"DRAFT" | "VALIDATED" | "FULFILLED" | "CANCELED"> | null;
  // Lista dos "a concluir": além do período, traz o que já venceu e as tarefas sem data (senão ficariam invisíveis).
  const openEnded = f.openEnded && status === "open";
  const date = { ...(f.from && !openEnded ? { gte: new Date(`${f.from}T00:00:00Z`) } : {}), ...(f.to ? { lte: new Date(`${f.to}T00:00:00Z`) } : {}) };
  const common = { organizationId: org, ...(f.caseId ? { caseId: f.caseId } : {}), ...(f.q ? { title: { contains: f.q, mode: "insensitive" as const } } : {}) };
  const clientCase = f.clientId ? { parties: { some: { clientId: f.clientId, organizationId: org } } } : {};
  const clientActivity = f.clientId ? { AND: [{ OR: [{ clientId: f.clientId }, { case: clientCase }] }] } : {};
  const taskDue: Prisma.TaskWhereInput = openEnded ? { OR: [{ dueDate: null }, { dueDate: date }] } : (f.from || f.to) ? { dueDate: date } : {};
  const limit = page.take ?? f.limit, offset = Math.max(0, page.offset ?? 0), take = offset + limit;
  const dir = page.desc ? "desc" as const : "asc" as const;
  const tw: Prisma.TaskWhereInput = { AND: [{ ...common, ...clientActivity, deletedAt: null, ...visible, ...(f.assigneeId ? { assigneeId: f.assigneeId } : {}), ...(taskStatus ? { status: { in: taskStatus } } : {}) }, ...(page.undated ? [{ dueDate: null }] : Object.keys(taskDue).length ? [taskDue] : [])] };
  const dw: Prisma.DeadlineWhereInput = { ...common, case: { AND: [cv, clientCase] }, ...(f.assigneeId ? { responsibleId: f.assigneeId } : {}), ...(deadlineStatus ? { status: { in: deadlineStatus } } : {}), ...((f.from || f.to) ? { dueDate: date } : {}) };
  const eventKindWhere: Prisma.AgendaEventWhereInput = wantsHearing && wantsEvent ? {} : wantsHearing ? { kind: "HEARING" } : { kind: { not: "HEARING" } };
  const ew: Prisma.AgendaEventWhereInput = { ...common, ...clientActivity, ...eventKindWhere, deletedAt: null, ...visible, ...(f.assigneeId ? { assigneeId: f.assigneeId } : {}), ...(taskStatus ? { status: { in: taskStatus } } : {}), ...((f.from || f.to) ? { startsAt: { ...(f.from && !openEnded ? { gte: zonedToUtc(f.from, "00:00", ctx.timezone) } : {}), ...(f.to ? { lt: zonedToUtc(addDays(f.to, 1), "00:00", ctx.timezone) } : {}) } } : {}) };
  const term = page.search?.trim().slice(0, 100);
  const has = { contains: term ?? "", mode: "insensitive" as const };
  const byClient = can(ctx, "clients:read");
  const caseMatch: Prisma.CaseWhereInput = { OR: [{ title: has }, { number: has }, ...(byClient ? [{ parties: { some: { organizationId: org, name: has } } }] : [])] };
  const searchDirect = { OR: [{ title: has }, { case: caseMatch }, ...(byClient ? [{ client: { name: has } }] : [])] };
  if (term) { (tw.AND as Prisma.TaskWhereInput[]).push(searchDirect); ew.AND = [searchDirect]; dw.AND = [{ OR: [{ title: has }, { case: caseMatch }] }]; }
  const tk = can(ctx, "tasks:read") && types.includes("TASK"), dl = can(ctx, "deadlines:read") && types.includes("DEADLINE") && !page.undated, ev = !page.undated && (can(ctx, "deadlines:read") || can(ctx, "tasks:read")) && (wantsHearing || wantsEvent);
  // Atrasados (aberto e antes de hoje) contados no banco: a página mostrada nunca serve de base para contagem.
  const today = todayYmd(ctx.timezone), todayDate = new Date(`${today}T00:00:00Z`);
  const openTask: Prisma.TaskWhereInput = { status: { in: ["TODO", "IN_PROGRESS", "WAITING"] } };
  const withClient = Boolean(page.withClient) && can(ctx, "clients:read");
  const caseSel = withClient ? activityCaseSelect : { title: true } as const;
  const [tasks, deadlines, events, tc, dc, ec, hc, lt, ld, le] = await Promise.all([
    tk ? db.task.findMany({ where: tw, orderBy: [{ dueDate: { sort: dir, nulls: "last" } }, { id: "asc" }], take, include: { case: { select: caseSel }, ...(withClient ? activityClientSelect : {}) } }) : [],
    dl ? db.deadline.findMany({ where: dw, orderBy: [{ dueDate: dir }, { id: "asc" }], take, include: { case: { select: caseSel } } }) : [],
    ev ? db.agendaEvent.findMany({ where: ew, orderBy: [{ startsAt: dir }, { id: "asc" }], take, include: { case: { select: caseSel }, ...(withClient ? activityClientSelect : {}) } }) : [],
    tk ? db.task.count({ where: tw }) : 0, dl ? db.deadline.count({ where: dw }) : 0, ev ? db.agendaEvent.count({ where: ew }) : 0,
    ev && wantsHearing ? db.agendaEvent.count({ where: { AND: [ew, { kind: "HEARING" }] } }) : 0,
    tk ? db.task.count({ where: { AND: [tw, openTask, { dueDate: { lt: todayDate } }] } }) : 0,
    dl ? db.deadline.count({ where: { AND: [dw, { status: { in: ["DRAFT", "VALIDATED"] }, dueDate: { lt: todayDate } }] } }) : 0,
    ev ? db.agendaEvent.count({ where: { AND: [ew, { status: { in: ["TODO", "IN_PROGRESS", "WAITING"] }, startsAt: { lt: zonedToUtc(today, "00:00", ctx.timezone) } }] } }) : 0,
  ]);
  const names = await userNames(ctx, [...tasks.map(t => t.assigneeId), ...deadlines.map(d => d.responsibleId), ...events.map(e => e.assigneeId)]);
  // o telefone só acompanha reunião (é quando a secretária precisa ligar)
  const who = (row: object, meeting = false) => {
    if (!withClient) return {};
    const c = activityClient(row);
    return { clientName: c.name, clientPhone: meeting ? c.phone : null };
  };
  const items: Activity[] = [
    ...tasks.map(t => ({ id: t.id, kind: "TASK" as const, title: t.title, date: t.dueDate ? dateToYmd(t.dueDate) : null, time: null, status: t.status, originalStatus: t.status, href: `/tarefas/${t.id}`, assigneeId: t.assigneeId, caseId: t.caseId, caseTitle: t.case?.title ?? null, canWrite: can(ctx, "tasks:write"), assigneeName: t.assigneeId ? names.get(t.assigneeId) ?? null : null, ...who(t) })),
    ...deadlines.map(d => ({ id: d.id, kind: "DEADLINE" as const, title: d.title, date: dateToYmd(d.dueDate), time: null, status: (d.status === "DRAFT" ? "TODO" : d.status === "VALIDATED" ? "IN_PROGRESS" : d.status === "FULFILLED" ? "DONE" : "CANCELED") as Activity["status"], originalStatus: d.status, href: `/prazos/${d.id}`, assigneeId: d.responsibleId, caseId: d.caseId, caseTitle: d.case.title, canWrite: can(ctx, "deadlines:write"), assigneeName: d.responsibleId ? names.get(d.responsibleId) ?? null : null, ...who(d) })),
    ...events.map(e => { const s = utcToZoned(e.startsAt, ctx.timezone); return { id: e.id, kind: "EVENT" as const, title: e.title, date: s.ymd, time: e.allDay ? null : s.hhmm, status: e.status, originalStatus: e.status, href: `/agenda/${e.id}`, assigneeId: e.assigneeId, caseId: e.caseId, caseTitle: e.case?.title ?? null, canWrite: canEditEvent(ctx, e.kind), assigneeName: e.assigneeId ? names.get(e.assigneeId) ?? null : null, hearing: e.kind === "HEARING", started: e.startsAt <= new Date(), ...who(e, e.kind === "MEETING") }; }),
  ];
  const sign = page.desc ? -1 : 1;
  items.sort((a,b) => sign * ((a.date ?? "9999").localeCompare(b.date ?? "9999") || (a.time ?? "").localeCompare(b.time ?? "")) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const total = tc + dc + ec;
  const counts = { TASK: tc, DEADLINE: dc, HEARING: hc, EVENT: ec - hc };
  return { items: items.slice(offset, offset + limit), total, truncated: total > offset + limit, counts, overdue: lt + ld + le, pastEvents: le };
}

export async function setActivityStatus(ctx: TenantContext, kind: ActivityKind, id: string, raw: string) {
  z.enum(ACTIVITY_KINDS).parse(kind); z.uuid().parse(id);
  const status = z.enum(["TODO", "IN_PROGRESS", "WAITING", "DONE", "CANCELED"]).parse(raw);
  if (kind === "TASK") return changeTaskStatus(ctx, id, status);
  if (kind === "EVENT") return changeEventStatus(ctx, id, status);
  if (status === "DONE") return fulfillDeadline(ctx, id);
  if (status === "CANCELED") return cancelDeadline(ctx, id);
  throw new ValidationError("Valide o prazo na ficha. O quadro não substitui a validação humana.");
}
