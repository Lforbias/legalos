"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { confirmAccessReview, saveRunbook, setMaintenance } from "@/server/services/platform-ops.service";
import type { PlatformCtx } from "@/server/services/platform.service";

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}

export async function saveRunbookAction(kind: string, steps: string) {
  return act("/admin/saude", (pc) => saveRunbook(pc, parse(z.string().min(1).max(40), kind), parse(z.string().max(4000), steps)));
}
export async function setMaintenanceAction(hours: number) {
  return act("/admin/saude", (pc) => setMaintenance(pc, parse(z.number(), hours)));
}
export async function confirmAccessReviewAction() {
  return act("/admin/auditoria", (pc) => confirmAccessReview(pc));
}
