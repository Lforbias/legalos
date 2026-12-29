"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { executeFinanceBalanceAdjust, type BalanceAdjustResult } from "@/server/services/finance-balance-adjust.service";

const touch = () => {
  for (const p of ["/financeiro", "/financeiro/acerto-financeiro", "/financeiro/lancamentos", "/financeiro/fluxo-de-caixa", "/financeiro/fechamento"]) revalidatePath(p);
};

const schema = z.object({
  accountId: uuidSchema,
  cutoffDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Informe a data de corte."),
  informedBalance: z.string().trim().min(1, "Informe o saldo do mês.").max(30),
  checked: z.boolean(),
  entryIds: z.array(uuidSchema).max(10_000, "Escolha no máximo 10.000 movimentos por acerto."),
});

export async function executeFinanceBalanceAdjustAction(input: unknown): Promise<ActionState<BalanceAdjustResult>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const result = await executeFinanceBalanceAdjust(ctx, parse(schema, input));
    touch();
    return result;
  });
}
