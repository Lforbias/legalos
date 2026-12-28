"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { fulfillDeadline, reopenDeadline } from "@/server/services/deadline.service";
import { changeTaskStatus, rescheduleTask } from "@/server/services/task.service";

const touch = () => {
  revalidatePath("/escritorio");
  revalidatePath("/escritorio/juridico");
};
const kindSchema = z.enum(["deadline", "task"]);

export async function completeFirstThingAction(kind: string, id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    if (parse(kindSchema, kind) === "deadline") await fulfillDeadline(ctx, parse(uuidSchema, id));
    else await changeTaskStatus(ctx, parse(uuidSchema, id), "DONE");
    touch();
    return undefined;
  });
}

export async function undoCompleteFirstThingAction(kind: string, id: string, previousStatus: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    if (parse(kindSchema, kind) === "deadline") await reopenDeadline(ctx, parse(uuidSchema, id), "Desfeito logo após concluir na tela inicial");
    else await changeTaskStatus(ctx, parse(uuidSchema, id), parse(z.enum(["TODO", "IN_PROGRESS", "WAITING"]), previousStatus));
    touch();
    return undefined;
  });
}

/** Só tarefa: não existe adiamento de prazo legal por aqui. */
export async function postponeTaskAction(id: string): Promise<ActionState<{ previous: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await rescheduleTask(ctx, parse(uuidSchema, id), addDays(todayYmd(ctx.timezone), 1));
    touch();
    return r;
  });
}

export async function undoPostponeTaskAction(id: string, previous: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await rescheduleTask(ctx, parse(uuidSchema, id), String(previous));
    touch();
    return undefined;
  });
}
