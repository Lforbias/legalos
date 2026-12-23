import { z } from "zod";
import { db } from "@/lib/db/client";
import { isYmd } from "@/lib/dates/ymd";
import { utcToZoned, zonedToUtc } from "@/lib/dates/zoned";
import { can, assertCan, type TenantContext } from "@/server/context";
import { getEvent, visibleEvents } from "./agenda.service";

/** Sem horário de término, o compromisso ocupa uma hora para efeito do aviso. */
const DEFAULT_MS = 60 * 60_000;

const time = z.union([z.literal(""), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)]);
export const conflictQuerySchema = z.object({
  date: z.string().refine(isYmd),
  allDay: z.boolean(),
  startTime: time,
  endTime: time,
  userIds: z.array(z.uuid()).max(100),
  /** Compromisso que está sendo remarcado: não conta contra ele mesmo. */
  eventId: z.uuid().optional(),
});
export type ConflictQuery = z.input<typeof conflictQuerySchema>;

export type ScheduleConflict = {
  /** Nulo quando o compromisso é de processo sigiloso que o usuário não pode ver. */
  id: string | null;
  title: string | null;
  date: string;
  startTime: string;
  endTime: string;
  people: string[];
};

/**
 * Compromissos que já ocupam o horário das mesmas pessoas (responsável ou colaborador). Só informa: quem salva decide.
 * Fica fora de createEvent/updateEvent de propósito: MCP, importações e automações continuam gravando direto.
 */
export async function findScheduleConflicts(ctx: TenantContext, raw: ConflictQuery): Promise<ScheduleConflict[]> {
  if (!can(ctx, "deadlines:write") && !can(ctx, "tasks:write")) assertCan(ctx, "deadlines:write");
  const q = conflictQuerySchema.parse(raw);
  if (q.allDay || !q.startTime) return [];
  const start = zonedToUtc(q.date, q.startTime, ctx.timezone);
  const rawEnd = q.endTime ? zonedToUtc(q.date, q.endTime, ctx.timezone) : null;
  const end = rawEnd && rawEnd > start ? rawEnd : new Date(start.getTime() + DEFAULT_MS);
  const org = ctx.organizationId;
  const userIds = new Set(q.userIds);

  if (q.eventId) {
    const current = await getEvent(ctx, q.eventId);
    const sameTime = !current.allDay && current.startsAt.getTime() === start.getTime() && (current.endsAt?.getTime() ?? null) === (rawEnd?.getTime() ?? null);
    // Editar título ou descrição não é remarcar: só avisa se mudou o horário ou a pessoa.
    if (sameTime && q.userIds.every((u) => u === current.assigneeId)) return [];
    const collaborators = await db.activityCollaborator.findMany({ where: { organizationId: org, activityKind: "EVENT", activityId: q.eventId }, select: { userId: true } });
    for (const c of collaborators) userIds.add(c.userId);
  }
  if (!userIds.size) return [];

  const ids = [...userIds];
  const shared = await db.activityCollaborator.findMany({ where: { organizationId: org, activityKind: "EVENT", userId: { in: ids } }, select: { activityId: true, userId: true } });
  const rows = await db.agendaEvent.findMany({
    where: {
      organizationId: org,
      deletedAt: null,
      allDay: false,
      status: { notIn: ["DONE", "CANCELED"] },
      ...(q.eventId ? { id: { not: q.eventId } } : {}),
      startsAt: { lt: end },
      AND: [
        // processo excluído: o compromisso já não aparece na agenda de ninguém
        { OR: [{ caseId: null }, { case: { deletedAt: null } }] },
        { OR: [{ endsAt: { gt: start } }, { startsAt: { gt: new Date(start.getTime() - DEFAULT_MS) } }] },
        { OR: [{ assigneeId: { in: ids } }, { id: { in: shared.map((s) => s.activityId) } }] },
      ],
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    take: 50,
    select: { id: true, title: true, startsAt: true, endsAt: true, assigneeId: true },
  });
  const overlapping = rows.filter((e) => (e.endsAt && e.endsAt > e.startsAt ? e.endsAt.getTime() : e.startsAt.getTime() + DEFAULT_MS) > start.getTime()).slice(0, 10);
  if (!overlapping.length) return [];

  const [visible, members] = await Promise.all([
    db.agendaEvent.findMany({ where: { AND: [{ organizationId: org, id: { in: overlapping.map((e) => e.id) } }, visibleEvents(ctx)] }, select: { id: true } }),
    db.membership.findMany({ where: { organizationId: org, userId: { in: ids } }, select: { userId: true, user: { select: { name: true } } } }),
  ]);
  const seen = new Set(visible.map((v) => v.id));
  const names = new Map(members.map((m) => [m.userId, m.user.name]));
  return overlapping.map((e) => {
    const busy = new Set([e.assigneeId, ...shared.filter((s) => s.activityId === e.id).map((s) => s.userId)]);
    const s = utcToZoned(e.startsAt, ctx.timezone);
    return {
      id: seen.has(e.id) ? e.id : null,
      title: seen.has(e.id) ? e.title : null,
      date: s.ymd,
      startTime: s.hhmm,
      endTime: e.endsAt ? utcToZoned(e.endsAt, ctx.timezone).hhmm : "",
      people: ids.filter((u) => busy.has(u)).map((u) => names.get(u) ?? "Sem nome"),
    };
  });
}
