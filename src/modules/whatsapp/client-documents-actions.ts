"use server";

import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { listClientDocumentsToSend } from "@/server/services/client-documents-send.service";
import { requireTenant } from "@/server/session";

export async function listClientDocumentsToSendAction(clientId: string): Promise<ActionState<{ id: string; name: string; sizeBytes: number }[]>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return listClientDocumentsToSend(ctx, parse(uuidSchema, clientId));
  });
}
