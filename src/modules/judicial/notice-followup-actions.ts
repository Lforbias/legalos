"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { setEscalationDays } from "@/server/services/notice-followup.service";

const daysSchema = z.coerce.number().int().min(0).max(30);

export async function setEscalationDaysAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setEscalationDays(ctx, parse(daysSchema, form.get("dias")));
    revalidatePath("/escritorio/juridico/publicacoes");
    revalidatePath("/integracoes");
    return undefined;
  });
}
