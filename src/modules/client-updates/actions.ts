"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { dismissClientUpdate, sendClientUpdate } from "@/server/services/client-updates.service";
import { requireTenant } from "@/server/session";

const PATH = "/escritorio/juridico/clientes-informados";

export async function sendClientUpdateAction(id: string, text: string): Promise<ActionState<{ status: string; error?: string | null }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await sendClientUpdate(ctx, parse(uuidSchema, id), parse(z.string().max(4000), text));
    revalidatePath(PATH);
    return { status: r.status, error: r.error ?? null };
  });
}

export async function dismissClientUpdateAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await dismissClientUpdate(ctx, parse(uuidSchema, id));
    revalidatePath(PATH);
    return undefined;
  });
}
