"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { runAction } from "@/server/action-helpers";
import { refusePublic, sendPublicCode, signPublic } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

/** Ações das páginas públicas de assinatura: sem sessão. O Next confere a origem da requisição (CSRF); o limite de uso fica no serviço. */
const tokenSchema = z.string().min(20).max(80);

export async function sendSignatureCodeAction(token: string): Promise<ActionState<{ channelHint: string; expiresInMinutes: number }>> {
  return runAction(async () => sendPublicCode(tokenSchema.parse(token), await getRequestMeta()));
}

export async function signAsSignerAction(token: string, input: unknown): Promise<ActionState<{ completed: boolean; verifyId: string }>> {
  return runAction(async () => {
    const r = await signPublic(tokenSchema.parse(token), input, await getRequestMeta());
    revalidatePath("/assinaturas");
    return r;
  });
}

export async function refuseAsSignerAction(token: string, reason?: string): Promise<ActionState> {
  return runAction(async () => {
    await refusePublic(tokenSchema.parse(token), reason, await getRequestMeta());
    revalidatePath("/assinaturas");
    return undefined;
  });
}
