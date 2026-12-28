"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { createMonitor, deleteMonitor, monitorAllClients, setMonitorEnabled, setMonitorRecipients, syncDjen, updateMonitorSettings, type DjenSyncResult } from "@/server/services/djen.service";
import { requireTenant } from "@/server/session";

const label = z.string().trim().min(2, "Dê um nome.").max(80);
const monitorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("OAB"), label, oabNumber: z.string().trim().min(1, "Informe o número da OAB."), oabUf: z.string().trim().length(2, "Selecione a UF.") }),
  z.object({ kind: z.literal("NAME"), label, term: z.string().trim().min(5, "Informe o nome completo.").max(120), personType: z.enum(["PF", "PJ"]) }),
  z.object({ kind: z.literal("DOCUMENT"), label, term: z.string().trim().min(11, "Informe o CPF ou CNPJ.").max(20) }),
]);
const settingsSchema = z.object({
  requireTerms: z.array(z.string().max(60)).max(10),
  excludeTerms: z.array(z.string().max(60)).max(10),
  courts: z.array(z.string().max(8)).max(40),
  recipientIds: z.array(uuidSchema).max(30),
  autoDiscardDuplicates: z.boolean(),
});

export async function updateMonitorSettingsAction(id: string, input: z.input<typeof settingsSchema>): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await updateMonitorSettings(ctx, parse(uuidSchema, id), parse(settingsSchema, input));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function createMonitorAction(input: z.input<typeof monitorSchema>): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await createMonitor(ctx, parse(monitorSchema, input));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function setMonitorEnabledAction(id: string, enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setMonitorEnabled(ctx, parse(uuidSchema, id), parse(z.boolean(), enabled));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function deleteMonitorAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await deleteMonitor(ctx, parse(uuidSchema, id));
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function syncDjenAction(id: string): Promise<ActionState<DjenSyncResult>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await syncDjen(ctx, parse(uuidSchema, id));
    revalidatePath("/integracoes");
    revalidatePath("/escritorio/juridico/publicacoes");
    revalidatePath("/processos");
    return r;
  });
}

export async function setMonitorRecipientsAction(id: string, target: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const [kind, ref] = target.split(":");
    const uid = kind === "u" ? parse(uuidSchema, ref) : null;
    const tid = kind === "t" ? parse(uuidSchema, ref) : null;
    await setMonitorRecipients(ctx, parse(uuidSchema, id), { userId: uid, teamId: tid });
    revalidatePath("/integracoes");
    return undefined;
  });
}

export async function monitorAllClientsAction(): Promise<ActionState<{ created: number; already: number; skipped: { name: string; reason: string }[] }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await monitorAllClients(ctx);
    revalidatePath("/integracoes");
    return r;
  });
}
