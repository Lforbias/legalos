import { db } from "@/lib/db/client";
import { uuidSchema } from "@/lib/validation/common";
import { can, type TenantContext } from "@/server/context";
import { getDocument } from "@/server/services/document.service";

/** O que o formulário de assinatura já traz preenchido quando se chega de um documento (`?documento=`) ou de um cliente (`?cliente=`). */
export async function signaturePrefill(ctx: TenantContext, sp: { documento?: string; cliente?: string }) {
  const documentId = uuidSchema.safeParse(sp.documento);
  // Sem acesso ou inexistente: o formulário abre vazio, como sempre.
  const data = documentId.success ? await getDocument(ctx, documentId.data).catch(() => null) : null;
  const doc = data && data.doc.mimeType === "application/pdf" ? data.doc : null;
  const clientParam = uuidSchema.safeParse(sp.cliente);
  const clientId = doc ? doc.clientId : clientParam.success ? clientParam.data : null;
  const client = clientId && can(ctx, "clients:read") ? await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } }) : null;
  if (!doc && !client) return null;
  return {
    clientId: client?.id,
    clientLabel: client?.name,
    caseId: doc?.caseId ?? undefined,
    caseLabel: data?.owner.case?.title,
    defaultSigner: client?.name,
    document: doc ? { id: doc.id, name: doc.name } : undefined,
  };
}
