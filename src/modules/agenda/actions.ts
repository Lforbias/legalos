"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { createEvent, deleteEvent, updateEvent } from "@/server/services/agenda.service";
import { listCaseOptions } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { can } from "@/server/context";
import { todayYmd } from "@/lib/dates/ymd";
import { activityTypes } from "./activity-types";
import { eventSchema } from "./schemas";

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
