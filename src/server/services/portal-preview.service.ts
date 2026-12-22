import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { hiddenCaseIds } from "./case.service";
import { queryPortalSignatures } from "./portal-signature.service";
import { queryApprovedUpdates, queryClientMessages, queryClientPendings } from "./portal-plus.service";
import { queryPortalCase, queryPortalCases, queryPortalDocuments } from "./portal.service";

/**
 * "Ver como o cliente vê": o escritório lê o que o portal mostraria a um cliente. Não cria conta, sessão nem convite,
 * não grava nada além da auditoria e não marca nada como lido. As regras de compartilhamento são as do próprio portal
 * e, além delas, o sigilo vale para quem está olhando: processo sigiloso fora da equipe não aparece na prévia.
 */
const PERMISSIONS = ["clients:read", "clients:write", "cases:read", "documents:read"] as const;

export function canPreviewPortal(ctx: TenantContext) {
  return PERMISSIONS.every((p) => can(ctx, p));
}

async function previewClient(ctx: TenantContext, clientId: string) {
  for (const p of PERMISSIONS) assertCan(ctx, p);
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  return client;
}

export async function previewPortalHome(ctx: TenantContext, clientId: string) {
  const client = await previewClient(ctx, clientId);
  const ids = [client.id];
  const [cases, documents, pendings, messages, hiddenIds, signatures] = await Promise.all([queryPortalCases(ctx, ids), queryPortalDocuments(ctx, ids), queryClientPendings(ctx, ids), queryClientMessages(ctx, ids), hiddenCaseIds(ctx), queryPortalSignatures(ctx, ids, null)]);
  const hidden = new Set(hiddenIds);
  const visible = {
    cases: cases.filter((c) => !hidden.has(c.id)),
    documents: documents.filter((d) => !d.caseId || !hidden.has(d.caseId)),
    pendings: pendings.filter((p) => !p.caseId || !hidden.has(p.caseId)),
    signatures: {
      toSign: signatures.toSign.filter((r) => !r.caseId || !hidden.has(r.caseId)),
      signed: signatures.signed.filter((r) => !r.caseId || !hidden.has(r.caseId)),
    },
  };
  // quantos itens o cliente vê e quem está olhando não pode ver (só a contagem, sem título)
  const withheld = cases.length - visible.cases.length + (documents.length - visible.documents.length) + (pendings.length - visible.pendings.length) + (signatures.toSign.length - visible.signatures.toSign.length) + (signatures.signed.length - visible.signatures.signed.length);
  await audit({ action: "portal.preview", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client", resourceId: client.id, meta: ctx.meta });
  return { client, ...visible, messages, withheld };
}

export async function previewPortalCase(ctx: TenantContext, clientId: string, caseId: string) {
  const client = await previewClient(ctx, clientId);
  const hidden = await hiddenCaseIds(ctx);
  const data = hidden.includes(caseId) ? null : await queryPortalCase(ctx, [client.id], caseId);
  if (!data) throw new NotFoundError("Processo não encontrado.");
  const updates = await queryApprovedUpdates(ctx, data.case.id);
  await audit({ action: "portal.preview", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client", resourceId: client.id, metadata: { caseId: data.case.id }, meta: ctx.meta });
  return { client, ...data, updates };
}
