"use server";

import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { draftMovementMessage, draftTaskMessage, type MessageDraft } from "@/server/services/message-draft.service";

/** Prepara o rascunho (não envia nada). Sem revalidatePath: o campo aberto não pode ser remontado. */
export async function prepareMessageAction(kind: "movement" | "task", id: string): Promise<ActionState<MessageDraft>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const target = parse(uuidSchema, id);
    return parse(z.enum(["movement", "task"]), kind) === "movement" ? draftMovementMessage(ctx, target) : draftTaskMessage(ctx, target);
  });
}
