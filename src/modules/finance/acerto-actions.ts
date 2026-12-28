"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { ignoreHuntItem, restoreHuntItem } from "@/server/services/money-hunt.service";
import { createAcerto, registerAcertoTransfer } from "@/server/services/acerto.service";

const touch = () => {
  for (const p of ["/financeiro", "/financeiro/acerto", "/financeiro/parado", "/financeiro/terceiros", "/financeiro/exito", "/financeiro/lancamentos"]) revalidatePath(p);
};
const id = z.string().refine((v) => v === "" || z.uuid().safeParse(v).success, "Identificador inválido.");
const money = z.string().max(30);
const acertoSchema = z.object({
  requestKey: uuidSchema, clientId: uuidSchema, caseId: id, contractId: id, gross: money, fee: money,
  expenses: z.array(z.object({ description: z.string().max(120), amount: money })).max(20),
  date: z.string().max(10), accountId: id, alreadyReceived: z.boolean(), checked: z.boolean(),
});
const kind = z.enum(["alvara", "acordo", "transito"]);

export async function createAcertoAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await createAcerto(ctx, parse(acertoSchema, input));
    touch();
    return undefined;
  });
}

export async function acertoTransferAction(settlementId: string, date: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await registerAcertoTransfer(ctx, parse(uuidSchema, settlementId), parse(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."), date));
    touch();
    return undefined;
  });
}

export async function ignoreHuntAction(caseId: string, milestone: string, note: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await ignoreHuntItem(ctx, parse(uuidSchema, caseId), parse(kind, milestone), parse(z.string().max(300), note));
    touch();
    return undefined;
  });
}

export async function restoreHuntAction(caseId: string, milestone: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await restoreHuntItem(ctx, parse(uuidSchema, caseId), parse(kind, milestone));
    touch();
    return undefined;
  });
}
