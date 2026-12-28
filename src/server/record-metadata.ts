import type { Metadata } from "next";
import { uuidSchema } from "@/lib/validation/common";
import type { TenantContext } from "@/server/context";
import { requireTenant } from "@/server/session";

/**
 * Título da aba com o nome do registro. `load` é o mesmo serviço da tela (permissão e sigilo);
 * sem acesso ou inexistente, fica o nome genérico.
 */
export async function recordMetadata(fallback: string, params: Promise<{ id: string }>, load: (ctx: TenantContext, id: string) => Promise<string>): Promise<Metadata> {
  const { ctx } = await requireTenant();
  const id = uuidSchema.safeParse((await params).id);
  const title = id.success ? await load(ctx, id.data).catch(() => "") : "";
  return { title: title || fallback };
}
