"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { runAction } from "@/server/action-helpers";
import { deleteChatExport, generateChatAnnex, setMessageMarked, transcribeMarked } from "@/server/services/chat-export.service";
import { requireTenant } from "@/server/session";

const touch = () => revalidatePath("/clientes/[id]/conversas", "layout");

export async function markChatMessageAction(exportId: string, seq: number, marked: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setMessageMarked(ctx, uuidSchema.parse(exportId), z.number().int().positive().parse(seq), z.boolean().parse(marked));
    touch();
    return undefined;
  });
}

export async function transcribeChatAction(exportId: string): Promise<ActionState<{ done: number; left: number }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await transcribeMarked(ctx, uuidSchema.parse(exportId));
    touch();
    return r;
  });
}

export async function generateChatAnnexAction(exportId: string): Promise<ActionState<{ documentId: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return generateChatAnnex(ctx, uuidSchema.parse(exportId));
  });
}

export async function deleteChatExportAction(exportId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await deleteChatExport(ctx, uuidSchema.parse(exportId));
    touch();
    return undefined;
  });
}
