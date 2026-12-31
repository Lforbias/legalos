"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { setActivationMilestone, setDailyDigestEnabled, setOrganizationTestAccount } from "@/server/services/platform-metrics.service";

export async function setTestAccountAction(orgId: string, isTest: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await setOrganizationTestAccount(pc, parse(uuidSchema, orgId), parse(z.boolean(), isTest));
    revalidatePath("/admin", "layout");
    return undefined;
  });
}

export async function setActivationMilestoneAction(key: string): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await setActivationMilestone(pc, parse(z.string().max(30), key));
    revalidatePath("/admin/onboarding");
    return undefined;
  });
}

export async function setDailyDigestAction(enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await setDailyDigestEnabled(pc, parse(z.boolean(), enabled));
    revalidatePath("/admin");
    return undefined;
  });
}
