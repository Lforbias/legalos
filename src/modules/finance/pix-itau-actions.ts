"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { cancelPixCharge, checkPixCharge, createPixCharge, MAX_PEM_BYTES, registerItauPixWebhook, saveItauPixConfig, setItauPixEnabled, testItauPix } from "@/server/services/fee-pix-itau.service";

const str = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; };
async function pem(fd: FormData, k: string): Promise<string | undefined> {
  const f = fd.get(k);
  if (!(f instanceof File) || f.size === 0) return undefined;
  if (f.size > MAX_PEM_BYTES) throw new ValidationError("Arquivo de certificado grande demais (máximo 20 KB).");
  return Buffer.from(await f.arrayBuffer()).toString("utf8");
}

/** Recebe o formulário com os arquivos .crt/.key: os segredos vão direto ao serviço, que cifra no cofre. Nada é devolvido à tela. */
export async function saveItauPixConfigAction(fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveItauPixConfig(ctx, {
      clientId: str(fd, "clientId") || undefined,
      clientSecret: str(fd, "clientSecret") || undefined,
      certPem: await pem(fd, "cert"),
      keyPem: await pem(fd, "key"),
      pixKey: str(fd, "pixKey"),
      sandbox: str(fd, "sandbox") === "on",
      accountId: parse(uuidSchema, str(fd, "accountId")),
      tokenUrl: str(fd, "tokenUrl") || undefined,
      apiUrl: str(fd, "apiUrl") || undefined,
    });
    revalidatePath("/financeiro/cobranca");
    return undefined;
  });
}
export async function testItauPixAction(): Promise<ActionState<{ webhookRegistered: boolean }>> {
  return runAction(async () => { const { ctx } = await requireTenant(); const r = await testItauPix(ctx); return { webhookRegistered: r.webhookRegistered }; });
}
export async function registerItauPixWebhookAction(): Promise<ActionState> {
  return runAction(async () => { const { ctx } = await requireTenant(); await registerItauPixWebhook(ctx); revalidatePath("/financeiro/cobranca"); return undefined; });
}
export async function setItauPixEnabledAction(on: boolean): Promise<ActionState> {
  return runAction(async () => { const { ctx } = await requireTenant(); await setItauPixEnabled(ctx, parse(z.boolean(), on)); revalidatePath("/financeiro/cobranca"); return undefined; });
}
export async function createPixChargeAction(entryId: string, kind: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await createPixCharge(ctx, parse(uuidSchema, entryId), parse(z.enum(["COB", "COBV"]), kind));
    revalidatePath(`/financeiro/lancamentos/${entryId}`);
    return undefined;
  });
}
export async function cancelPixChargeAction(chargeId: string, entryId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await cancelPixCharge(ctx, parse(uuidSchema, chargeId));
    revalidatePath(`/financeiro/lancamentos/${parse(uuidSchema, entryId)}`);
    return undefined;
  });
}
export async function checkPixChargeAction(chargeId: string, entryId: string): Promise<ActionState<{ status: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await checkPixCharge(ctx, parse(uuidSchema, chargeId));
    revalidatePath(`/financeiro/lancamentos/${parse(uuidSchema, entryId)}`);
    return r;
  });
}
