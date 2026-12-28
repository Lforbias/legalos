"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { resolveUnappliedMoney } from "@/server/services/title-account.service";

export async function resolveUnappliedMoneyAction(key: string, note: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await resolveUnappliedMoney(ctx, parse(z.string().max(80), key), parse(z.string().max(500), note));
    revalidatePath("/financeiro/resolver");
    return undefined;
  });
}
