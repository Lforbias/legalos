"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { interpretMovement } from "@/server/services/movement-ai.service";

export async function interpretMovementAction(eventId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await interpretMovement(ctx, parse(uuidSchema, eventId));
    revalidatePath(`/processos/${r.caseId}`);
    return undefined;
  });
}
