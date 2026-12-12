"use server";

import { revalidatePath } from "next/cache";
import { ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { MAX_PEM_BYTES } from "@/server/services/fee-pix-itau.service";
import { importItauStatement, saveItauStatementConfig, testItauStatement } from "@/server/services/itau-statement.service";

const str = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; };
async function pem(fd: FormData, k: string): Promise<string | undefined> {
  const f = fd.get(k);
  if (!(f instanceof File) || f.size === 0) return undefined;
  if (f.size > MAX_PEM_BYTES) throw new ValidationError("Arquivo de certificado grande demais (máximo 20 KB).");
  return Buffer.from(await f.arrayBuffer()).toString("utf8");
}

/** Segredos vão direto ao serviço, que cifra no cofre. Nada é devolvido à tela. */
export async function saveItauStatementConfigAction(fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveItauStatementConfig(ctx, {
      clientId: str(fd, "clientId") || undefined,
      clientSecret: str(fd, "clientSecret") || undefined,
      certPem: await pem(fd, "cert"),
      keyPem: await pem(fd, "key"),
      usePixCert: str(fd, "usePixCert") === "on",
      agency: str(fd, "agency"),
      account: str(fd, "account"),
      financeAccountId: parse(uuidSchema, str(fd, "financeAccountId")),
      tokenUrl: str(fd, "tokenUrl") || undefined,
      apiUrl: str(fd, "apiUrl") || undefined,
      autoImport: str(fd, "autoImport") === "on",
    });
    revalidatePath("/financeiro/cobranca");
    return undefined;
  });
}

export async function testItauStatementAction(): Promise<ActionState<{ todayLines: number }>> {
  return runAction(async () => { const { ctx } = await requireTenant(); const r = await testItauStatement(ctx); return { todayLines: r.todayLines }; });
}

export async function importItauStatementAction(fd: FormData): Promise<ActionState<{ id: string | null; imported: number; duplicates: number }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await importItauStatement(ctx, { start: str(fd, "start"), end: str(fd, "end") });
    revalidatePath("/financeiro/conciliacao");
    return { id: r.id, imported: r.imported, duplicates: r.duplicates };
  });
}
