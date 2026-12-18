"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { createSignature, registerReminder, resolveSignature } from "@/server/services/signature.service";
import { requireTenant } from "@/server/session";

function refresh(owner?: { caseId?: string; clientId?: string }) {
  revalidatePath("/assinaturas");
  revalidatePath("/alertas");
  if (owner?.caseId) revalidatePath(`/processos/${owner.caseId}`);
  if (owner?.clientId) revalidatePath(`/clientes/${owner.clientId}`);
}

export async function createSignatureAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const created = await createSignature(ctx, input);
    refresh({ caseId: created.caseId ?? undefined });
    return undefined;
  });
}

export async function resolveSignatureAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await resolveSignature(ctx, parse(uuidSchema, id), input);
    refresh();
    return undefined;
  });
}

export async function remindSignatureAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await registerReminder(ctx, parse(uuidSchema, id));
    refresh();
    return undefined;
  });
}
