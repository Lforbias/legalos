"use server";
import { revalidatePath } from "next/cache";
import { runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { completeFollowUp } from "@/server/services/chat-extras.service";
import { postponeItems } from "@/server/services/manager-routine.service";
import { assertCan } from "@/server/context";

export async function postponeItemsAction(input: { itemIds: string[]; day: string; note: string; assigneeId: string }) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const result = await postponeItems(ctx, input);
    revalidatePath("/atendimento/gestor");
    return result;
  });
}

export async function completeReturnAction(id: string) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    assertCan(ctx, "whatsapp:manage");
    await completeFollowUp(ctx, id);
    revalidatePath("/atendimento/gestor");
    return undefined;
  });
}
