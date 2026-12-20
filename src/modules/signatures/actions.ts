"use server";

import { revalidatePath } from "next/cache";
import { ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { connectAssinaAi, disconnectAssinaAi, resendViaAssinaAi, saveSignedDocumentNow, syncSignatureNow } from "@/server/services/assinaai.service";
import { listDocuments } from "@/server/services/document.service";
import { decideIdentity, getIdentityReview, purgeIdentityFiles, type DecideResult, type IdentityReview } from "@/server/services/signature-identity.service";
import { createSignatureTemplates, sendSignatureTest } from "@/server/services/signature-whatsapp.service";
import { syncTemplates } from "@/server/services/whatsapp-account.service";
import { getLegalosTrail, reissueLinks, removeSealCertificate, saveSealSettings, uploadSealCertificate, sealRequestNow, testSealSettings, type LegalosTrail } from "@/server/services/signature-legalos.service";
import { createSignature, registerReminder, resolveSignature } from "@/server/services/signature.service";
import { requireTenant } from "@/server/session";

function refresh(owner?: { caseId?: string; clientId?: string }) {
  revalidatePath("/assinaturas");
  revalidatePath("/alertas");
  if (owner?.caseId) revalidatePath(`/processos/${owner.caseId}`);
  if (owner?.clientId) revalidatePath(`/clientes/${owner.clientId}`);
}

export async function createSignatureAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const created = await createSignature(ctx, input);
    refresh({ caseId: created.caseId ?? undefined });
    return undefined;
  });
}

export async function resolveSignatureAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await resolveSignature(ctx, parse(uuidSchema, id), input);
    refresh();
    return undefined;
  });
}

export async function remindSignatureAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await registerReminder(ctx, parse(uuidSchema, id));
    refresh();
    return undefined;
  });
}

export async function connectAssinaAiAction(apiKey: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await connectAssinaAi(ctx, apiKey);
    refresh();
    return undefined;
  });
}

export async function disconnectAssinaAiAction(): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await disconnectAssinaAi(ctx);
    refresh();
    return undefined;
  });
}

export async function syncSignatureAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await syncSignatureNow(ctx, parse(uuidSchema, id));
    refresh();
    return undefined;
  });
}

export async function resendSignatureAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await resendViaAssinaAi(ctx, parse(uuidSchema, id));
    refresh();
    return undefined;
  });
}

// ---- Assinatura LegalOS (provider próprio)
export async function reissueLegalosAction(id: string, signerId?: string, via?: "WHATSAPP"): Promise<ActionState<{ sent: number; links: { signerId: string; name: string; url: string }[] }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await reissueLinks(ctx, parse(uuidSchema, id), signerId ? parse(uuidSchema, signerId) : undefined, new Date(), via === "WHATSAPP" ? "WHATSAPP" : undefined);
    refresh();
    return r;
  });
}

export async function sealLegalosAction(id: string): Promise<ActionState<{ status: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await sealRequestNow(ctx, parse(uuidSchema, id));
    refresh();
    return { status: r.status };
  });
}

export async function legalosTrailAction(id: string): Promise<ActionState<LegalosTrail>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return getLegalosTrail(ctx, parse(uuidSchema, id));
  });
}

/** PDFs já guardados em Documentos de um cliente ou processo (para escolher o que enviar à assinatura). */
export async function listPdfDocumentsAction(input: { clientId?: string; caseId?: string }): Promise<ActionState<{ id: string; name: string }[]>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const owner = input.caseId ? { caseId: parse(uuidSchema, input.caseId) } : { clientId: parse(uuidSchema, input.clientId) };
    return (await listDocuments(ctx, owner)).filter((d) => d.mimeType === "application/pdf").map((d) => ({ id: d.id, name: d.name }));
  });
}

// ---- Verificação de identidade (opcional) da assinatura LegalOS
export async function identityReviewAction(requestId: string): Promise<ActionState<IdentityReview>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return getIdentityReview(ctx, parse(uuidSchema, requestId));
  });
}

export async function decideIdentityAction(checkId: string, input: unknown): Promise<ActionState<DecideResult>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await decideIdentity(ctx, parse(uuidSchema, checkId), input);
    refresh();
    return r;
  });
}

// ---- WhatsApp da assinatura: teste e modelos da Meta
export async function testLegalosWhatsappAction(phone: string): Promise<ActionState<{ via: "template" | "text" }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await sendSignatureTest(ctx, String(phone ?? ""));
    return { via: r.via };
  });
}

export async function createSignatureTemplatesAction(): Promise<ActionState<{ created: string[]; existing: string[] }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await createSignatureTemplates(ctx);
    refresh();
    revalidatePath("/atendimento/configuracoes");
    return r;
  });
}

export async function purgeIdentityAction(checkId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await purgeIdentityFiles(ctx, parse(uuidSchema, checkId));
    refresh();
    return undefined;
  });
}

export async function saveSealSettingsAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveSealSettings(ctx, input);
    revalidatePath("/assinaturas");
    return undefined;
  });
}

export async function uploadSealCertificateAction(formData: FormData): Promise<ActionState<{ id: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const file = formData.get("file");
    const password = formData.get("password");
    const label = formData.get("label");
    if (!(file instanceof File) || typeof password !== "string" || typeof label !== "string") throw new ValidationError("Confira o arquivo, a senha e o nome do certificado.");
    if (!file.size || file.size > 100 * 1024) throw new ValidationError("O arquivo deve ter até 100 KB (certificado A1 em .pfx ou .p12).");
    const c = await uploadSealCertificate(ctx, { file: Buffer.from(await file.arrayBuffer()), password, label });
    revalidatePath("/assinaturas");
    return { id: c.id };
  });
}

export async function removeSealCertificateAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await removeSealCertificate(ctx, parse(uuidSchema, id));
    revalidatePath("/assinaturas");
    return undefined;
  });
}

export async function testSealSettingsAction(): Promise<ActionState<{ subject: string; issuer: string | null; timestamped: boolean }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await testSealSettings(ctx);
    return { subject: r.subject, issuer: r.issuer, timestamped: r.timestamped };
  });
}

export async function saveSignedDocumentAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveSignedDocumentNow(ctx, parse(uuidSchema, id));
    refresh();
    return undefined;
  });
}

export async function syncSignatureTemplatesAction(): Promise<ActionState<{ total: number; approved: number }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await syncTemplates(ctx);
    refresh();
    revalidatePath("/atendimento/configuracoes");
    return r;
  });
}
