"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { closeClock, closeSchema, confirmClock, confirmSchema, factSchema, recordFact } from "@/server/services/limitation.service";
import { requireTenant } from "@/server/session";

const ownerSchema = z.union([z.object({ leadId: uuidSchema }), z.object({ caseId: uuidSchema }), z.object({ clockId: uuidSchema })]);

const touch = () => {
  revalidatePath("/crm", "layout");
  revalidatePath("/processos", "layout");
  revalidatePath("/escritorio");
};

export async function recordFactAction(owner: unknown, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await recordFact(ctx, parse(ownerSchema, owner), parse(factSchema, input));
    touch();
    return undefined;
  });
}

export async function confirmClockAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await confirmClock(ctx, parse(uuidSchema, id), parse(confirmSchema, input));
    touch();
    return undefined;
  });
}

export async function closeClockAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await closeClock(ctx, parse(uuidSchema, id), parse(closeSchema, input));
    touch();
    return undefined;
  });
}
