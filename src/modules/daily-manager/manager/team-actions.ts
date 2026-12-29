"use server";
import { revalidatePath } from "next/cache";
import { runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { reassignEntries, remindOwner } from "@/server/services/manager-team.service";

export async function remindOwnerAction(personId: string, keys: string[] | undefined, note: string) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const result = await remindOwner(ctx, personId, keys, note);
    revalidatePath("/atendimento/gestor");
    return result;
  });
}

export async function reassignEntriesAction(keys: string[], toUserId: string) {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const result = await reassignEntries(ctx, keys, toUserId);
    revalidatePath("/atendimento/gestor");
    return result;
  });
}
