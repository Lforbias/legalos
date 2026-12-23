import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { utcToZoned } from "@/lib/dates/zoned";
import { ValidationError } from "@/lib/permissions/check";
import { HEARING_OUTCOME_LABEL, hearingOutcomeSchema, type HearingOutcomeInput } from "@/modules/agenda/schemas";
import { can, assertCan, type TenantContext } from "@/server/context";
import { getEvent, visibleEvents } from "./agenda.service";
import { audit } from "./audit.service";
import { logCaseEvent } from "./case.service";

/** Só se cobra o resultado de audiência recente: a base tem milhares de itens antigos importados. */
export const PENDING_DAYS = 7;
const HOUR_MS = 60 * 60_000;
const canWrite = (ctx: TenantContext) => can(ctx, "deadlines:write") || can(ctx, "tasks:write");

/** A audiência já passou? Com hora, depois do término (ou uma hora após o início); de dia inteiro, no dia seguinte. */
function isOver(ctx: TenantContext, e: { startsAt: Date; endsAt: Date | null; allDay: boolean }, now: Date) {
  if (e.allDay) return utcToZoned(e.startsAt, ctx.timezone).ymd < todayYmd(ctx.timezone, now);
  return (e.endsAt?.getTime() ?? e.startsAt.getTime() + HOUR_MS) <= now.getTime();
}

/** Audiências recentes sem resultado de quem está logado (responsável ou colaborador) ou sem responsável. */
export async function listPendingHearings(ctx: TenantContext, now = new Date()) {
  if (!canWrite(ctx)) return [];
  const mine = await db.activityCollaborator.findMany({ where: { organizationId: ctx.organizationId, activityKind: "EVENT", userId: ctx.userId }, select: { activityId: true } });
  const rows = await db.agendaEvent.findMany({
    where: {
      AND: [
        { organizationId: ctx.organizationId, deletedAt: null, kind: "HEARING", outcome: null, status: { not: "CANCELED" }, startsAt: { gte: new Date(now.getTime() - PENDING_DAYS * 24 * HOUR_MS), lte: now } },
        { OR: [{ assigneeId: ctx.userId }, { assigneeId: null }, { id: { in: mine.map((m) => m.activityId) } }] },
        visibleEvents(ctx),
      ],
    },
    orderBy: [{ startsAt: "desc" }, { id: "asc" }],
    take: 50,
    select: { id: true, title: true, startsAt: true, endsAt: true, allDay: true, case: { select: { title: true } } },
  });
  return rows.filter((e) => isOver(ctx, e, now)).map((e) => {
    const s = utcToZoned(e.startsAt, ctx.timezone);
    return { id: e.id, title: e.title, caseTitle: e.case?.title ?? null, date: s.ymd, startTime: e.allDay ? "" : s.hhmm };
  });
}

/**
 * Registra o que aconteceu e encerra a audiência. Não cria nada e não fala com o cliente: nova data, prazo e tarefa
 * são oferecidos na tela e só existem se a pessoa salvar cada um.
 */
export async function recordHearingOutcome(ctx: TenantContext, id: string, raw: HearingOutcomeInput, now = new Date()) {
  if (!canWrite(ctx)) assertCan(ctx, "deadlines:write");
  const { outcome, note } = hearingOutcomeSchema.parse(raw);
  const current = await getEvent(ctx, id);
  if (current.kind !== "HEARING") throw new ValidationError("O resultado só é registrado em audiências.");
  if (current.startsAt > now) throw new ValidationError("A audiência ainda não aconteceu.");
  if (current.status === "CANCELED") throw new ValidationError("Esta audiência está cancelada. Reabra antes de registrar o resultado.");
  await db.$transaction(async (tx) => {
    const updated = await tx.agendaEvent.updateMany({
      where: { id, organizationId: ctx.organizationId, deletedAt: null, updatedAt: current.updatedAt },
      data: { outcome, outcomeNote: note || null, outcomeAt: now, outcomeById: ctx.userId, status: "DONE", completedAt: current.completedAt ?? now },
    });
    if (updated.count !== 1) throw new ValidationError("A audiência mudou. Recarregue a página antes de registrar.");
    if (current.caseId) await logCaseEvent(tx, ctx, current.caseId, { kind: "AGENDA_STATUS", title: `Resultado da audiência: ${HEARING_OUTCOME_LABEL[outcome]} — ${current.title}`, description: note || null });
    const who = { organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "agenda_event", resourceId: id, meta: ctx.meta };
    await audit({ action: "agenda.outcome", ...who, metadata: { outcome } }, tx);
    // mesma trilha da conclusão comum (integrações do escritório que acompanham a situação)
    if (current.status !== "DONE") await audit({ action: "agenda.status", ...who, metadata: { from: current.status, to: "DONE" } }, tx);
  });
}
