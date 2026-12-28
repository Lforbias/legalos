"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { importFromOab, previewByOab } from "@/server/services/oab-preview.service";
import { requireTenant } from "@/server/session";

const oab = z.object({ oabNumber: z.string().trim().min(1, "Informe o número da OAB.").max(12), oabUf: z.string().trim().length(2, "Selecione a UF.") });
const importSchema = oab.extend({ numbers: z.array(z.string().max(30)).max(200), follow: z.boolean() });

export async function previewByOabAction(input: z.input<typeof oab>): Promise<ActionState<Awaited<ReturnType<typeof previewByOab>>>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return previewByOab(ctx, parse(oab, input));
  });
}

export async function importFromOabAction(input: z.input<typeof importSchema>): Promise<ActionState<Awaited<ReturnType<typeof importFromOab>>>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await importFromOab(ctx, parse(importSchema, input));
    revalidatePath("/processos");
    revalidatePath("/dashboard");
    revalidatePath("/escritorio/juridico/publicacoes");
    return r;
  });
}
