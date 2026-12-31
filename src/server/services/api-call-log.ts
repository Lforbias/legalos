/** Registro das chamadas da API: só método, caminho sem identificadores e resposta. Nunca o corpo nem a chave. */
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";

export const cleanPath = (pathname: string) => pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ":id").replace(/\/\d+(?=\/|$)/g, "/:n").slice(0, 200);

export async function logApiCall(organizationId: string, method: string, url: string, status: number): Promise<void> {
  try {
    await db.apiCall.create({ data: { organizationId, method, path: cleanPath(new URL(url).pathname), status } });
    if (Math.random() < 0.01) await db.apiCall.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 14 * 86_400_000) } } });
  } catch (e) {
    logger.warn("api_call.log_failed", { error: e instanceof Error ? e.message : String(e) });
  }
}
