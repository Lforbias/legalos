"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { saveHearingPrep } from "@/server/services/hearing-prep.service";
import { requireTenant } from "@/server/session";
import { hearingPrepSchema } from "./hearing-prep";

export async function saveHearingPrepAction(eventId: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveHearingPrep(ctx, parse(uuidSchema, eventId), parse(hearingPrepSchema, input));
    revalidatePath("/agenda/[id]/audiencia", "page");
    return undefined;
  });
}
