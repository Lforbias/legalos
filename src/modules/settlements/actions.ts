"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { cancelSettlement, createSettlement, setInstallmentPaid } from "@/server/services/settlement.service";
import { requireTenant } from "@/server/session";

const touch = () => {
  revalidatePath("/processos/[id]", "page");
  revalidatePath("/tarefas", "layout");
  revalidatePath("/agenda");
  revalidatePath("/dashboard");
};

export async function createSettlementAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await createSettlement(ctx, input);
    touch();
    return undefined;
  });
}

export async function setInstallmentPaidAction(id: string, paidOn: string | null): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setInstallmentPaid(ctx, parse(uuidSchema, id), paidOn);
    touch();
    return undefined;
  });
}

export async function cancelSettlementAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await cancelSettlement(ctx, parse(uuidSchema, id));
    touch();
    return undefined;
  });
}
