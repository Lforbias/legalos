"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/validation/common";
import { runAction } from "@/server/action-helpers";
import { markEventSeen } from "@/server/services/insights.service";
import { requireTenant } from "@/server/session";

export async function markEventSeenAction(eventId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await markEventSeen(ctx, eventId);
    revalidatePath("/alertas");
    return undefined;
  });
}
