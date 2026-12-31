"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireComercial } from "@/server/comercial";
import type { ComCtx } from "@/server/services/comercial.service";
import { addObjection, bringTrialsToFunnel, removeObjection } from "@/server/services/platform-wave6.service";

async function act(fn: (cx: ComCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { cx } = await requireComercial();
    await fn(cx);
    revalidatePath("/comercial");
    return undefined;
  });
}

export async function bringTrialsAction() {
  return act((cx) => bringTrialsToFunnel(cx));
}
export async function addObjectionAction(objection: string, answer: string) {
  return act((cx) => addObjection(cx, parse(z.string().max(200), objection), parse(z.string().max(2000), answer)));
}
export async function removeObjectionAction(id: string) {
  return act((cx) => removeObjection(cx, parse(uuidSchema, id)));
}
