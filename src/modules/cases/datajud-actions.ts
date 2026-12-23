"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { datajudCaseState, requestDatajudSync, testOrgDatajud, setOrgDatajudEnabled, type DatajudCaseState } from "@/server/services/datajud.service";
import { requireTenant } from "@/server/session";

/** Só enfileira: a consulta roda em segundo plano e a tela acompanha por `datajudStateAction`. */
export async function syncDatajudAction(caseId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await requestDatajudSync(ctx, parse(uuidSchema, caseId));
    return undefined;
  });
}

export async function datajudStateAction(caseId: string): Promise<ActionState<DatajudCaseState>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return datajudCaseState(ctx, parse(uuidSchema, caseId));
  });
}

export async function setDatajudEnabledAction(enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setOrgDatajudEnabled(ctx, parse(z.boolean(), enabled));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function testDatajudAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await testOrgDatajud(ctx);
    return undefined;
  });
}
