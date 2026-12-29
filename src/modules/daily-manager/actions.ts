"use server";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { proposeGuideRules, resolveDailyItem, saveDailyManagerSettings, startDailyRun } from "@/server/services/daily-manager.service";

export async function saveDailyManagerAction(input: unknown) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveDailyManagerSettings(ctx, input);
    revalidatePath("/atendimento/gestor");
    return undefined;
  });
}

export async function runDailyManagerAction() {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const { work } = await startDailyRun(ctx);
    after(work);
    revalidatePath("/atendimento/gestor");
    return undefined;
  });
}

export async function proposeGuideRulesAction() {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return proposeGuideRules(ctx);
  });
}

export async function resolveDailyItemAction(itemId: string, resolved: boolean) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await resolveDailyItem(ctx, itemId, resolved);
    revalidatePath("/atendimento/gestor");
    return undefined;
  });
}
