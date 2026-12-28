import { can, type TenantContext } from "@/server/context";
import { listDocuments, listDocumentsForClientCases } from "./document.service";

/**
 * Documentos que podem ser enviados a este cliente na conversa: os da ficha e os dos processos dele que quem
 * envia consegue ver (mesmas permissões e sigilo das telas de documentos).
 */
export async function listClientDocumentsToSend(ctx: TenantContext, clientId: string) {
  const own = await listDocuments(ctx, { clientId });
  const fromCases = can(ctx, "cases:read") ? await listDocumentsForClientCases(ctx, clientId, { onlyOurClient: true }) : [];
  const byId = new Map([...own, ...fromCases].map((d) => [d.id, d]));
  return [...byId.values()]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((d) => ({ id: d.id, name: d.name, sizeBytes: d.sizeBytes }));
}
