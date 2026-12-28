"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { saveAntiFraud } from "@/server/services/antifraud.service";
import { requireTenant } from "@/server/session";

const schema = z.object({
  verifyEnabled: z.boolean(),
  autoReply: z.boolean(),
  warnOnCharges: z.boolean(),
  warningText: z.string().max(500),
  pixKeys: z.array(z.string().max(120)).max(40),
  phones: z.array(z.string().max(40)).max(40),
});

export async function saveAntiFraudAction(input: z.input<typeof schema>): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveAntiFraud(ctx, parse(schema, input));
    revalidatePath("/atendimento/configuracoes");
    return undefined;
  });
}
