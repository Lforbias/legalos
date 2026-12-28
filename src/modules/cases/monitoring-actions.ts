"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { setCaseEventTags, setCourtMonitoring } from "@/server/services/case-monitoring.service";

export async function setCourtMonitoringAction(caseId: string, on: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const id = parse(uuidSchema, caseId);
    await setCourtMonitoring(ctx, id, parse(z.boolean(), on));
    revalidatePath(`/processos/${id}`);
    revalidatePath("/processos");
    return undefined;
  });
}

export async function setEventTagsAction(caseId: string, eventId: string, tags: string[]): Promise<ActionState<string[]>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const id = parse(uuidSchema, caseId);
    const clean = await setCaseEventTags(ctx, id, parse(uuidSchema, eventId), parse(z.array(z.string().max(60)).max(20), tags));
    revalidatePath(`/processos/${id}`);
    return clean;
  });
}
