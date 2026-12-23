"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { createEvent, deleteEvent, updateEvent } from "@/server/services/agenda.service";
import { findScheduleConflicts, type ScheduleConflict, type ConflictQuery } from "@/server/services/schedule-conflict.service";
import { recordHearingOutcome } from "@/server/services/hearing-outcome.service";
import { completeActivity, undoCompletion, type Completion } from "@/server/services/quick-complete.service";
import { listCaseOptions } from "@/server/services/case.service";
import { z } from "zod";
import { listActiveMembers } from "@/server/services/members";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { can } from "@/server/context";
import { todayYmd } from "@/lib/dates/ymd";
import { activityTypes } from "./activity-types";
import { eventSchema, hearingOutcomeSchema } from "./schemas";

const touch = () => {
  revalidatePath("/agenda");
  revalidatePath("/");
};

export async function createEventAction(input: unknown): Promise<ActionState<{ id: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const e = await createEvent(ctx, parse(eventSchema, input));
    touch();
    return { id: e.id };
  });
}

export async function updateEventAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await updateEvent(ctx, parse(uuidSchema, id), parse(eventSchema, input));
    touch();
    return undefined;
  });
}

/** Consulta feita pela tela antes de salvar; não grava nem bloqueia nada. */
export async function scheduleConflictsAction(input: ConflictQuery): Promise<ActionState<ScheduleConflict[]>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return findScheduleConflicts(ctx, input);
  });
}

export async function deleteEventAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await deleteEvent(ctx, parse(uuidSchema, id));
    touch();
    return undefined;
  });
}

/** O que a janela "Nova atividade" precisa quando é aberta pelo "+ Criar" do topo, em qualquer página. */
export async function newActivityOptionsAction() {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const [members, cases, labels] = await Promise.all([listActiveMembers(ctx), can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([]), can(ctx, "tasks:read") ? listTaskLabels(ctx) : Promise.resolve([])]);
    return { types: activityTypes(ctx), members: members.map((m) => ({ id: m.id, name: m.name })), cases, labels, userId: ctx.userId, today: todayYmd(ctx.timezone) };
  });
}

export async function recordHearingOutcomeAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await recordHearingOutcome(ctx, parse(uuidSchema, id), parse(hearingOutcomeSchema, input));
    touch();
    revalidatePath("/dashboard");
    revalidatePath("/agenda/[id]", "page");
    return undefined;
  });
}

const completionSchema = z.object({ kind: z.enum(["TASK", "EVENT"]), id: z.uuid(), status: z.enum(["TODO", "IN_PROGRESS", "WAITING"]), stageId: z.uuid().nullable() });
const touchActivity = () => {
  touch();
  revalidatePath("/tarefas", "layout");
  revalidatePath("/agenda/[id]", "page");
  revalidatePath("/processos/[id]", "page");
};

/** Concluir com um clique; devolve o necessário para desfazer. */
export async function completeActivityAction(kind: string, id: string): Promise<ActionState<Completion>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const done = await completeActivity(ctx, parse(z.enum(["TASK", "EVENT"]), kind), parse(uuidSchema, id));
    touchActivity();
    return done;
  });
}

export async function undoCompletionAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await undoCompletion(ctx, parse(completionSchema, input));
    touchActivity();
    return undefined;
  });
}
