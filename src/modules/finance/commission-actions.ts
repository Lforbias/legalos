"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { saveCommissionSettings, setEntryCommission } from "@/server/services/commission.service";
import { requireTenant } from "@/server/session";

const share = z.object({ userId: uuidSchema, percent: z.string().max(10) });
const settings = z.object({ enabled: z.boolean(), base: z.string(), dueRule: z.string(), dueDay: z.number(), defaultPercent: z.string().max(10), useCaseResponsible: z.boolean(), people: z.array(share).max(500) });

export async function saveCommissionSettingsAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveCommissionSettings(ctx, parse(settings, input));
    revalidatePath("/financeiro/cadastros");
    return undefined;
  });
}

export async function setEntryCommissionAction(entryId: string, shares: unknown, allInstallments: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setEntryCommission(ctx, parse(uuidSchema, entryId), parse(z.array(share).max(20), shares), parse(z.boolean(), allInstallments));
    revalidatePath(`/financeiro/lancamentos/${entryId}`);
    return undefined;
  });
}
