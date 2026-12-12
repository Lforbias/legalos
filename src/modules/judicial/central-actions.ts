"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { closeCentralNotices, reopenCentralNotice } from "@/server/services/central-judicial.service";

const idsSchema = z.array(uuidSchema).min(1).max(200);
const reasonSchema = z.string().max(300).optional();

/** Concluir (tratada) uma ou várias publicações. */
export async function concludeCentralAction(ids: string[]): Promise<ActionState<number>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const changed = await closeCentralNotices(ctx, parse(idsSchema, ids), "tratar");
    revalidatePath("/escritorio/juridico/publicacoes");
    return changed;
  });
}

/** Descartar uma ou várias publicações, com motivo opcional. */
export async function discardCentralAction(ids: string[], reason?: string): Promise<ActionState<number>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const changed = await closeCentralNotices(ctx, parse(idsSchema, ids), "descartar", parse(reasonSchema, reason));
    revalidatePath("/escritorio/juridico/publicacoes");
    return changed;
  });
}

export async function reopenCentralAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await reopenCentralNotice(ctx, parse(uuidSchema, id));
    revalidatePath("/escritorio/juridico/publicacoes");
    return undefined;
  });
}
