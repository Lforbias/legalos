import { db } from "@/lib/db/client";
import { can, type TenantContext } from "@/server/context";

/**
 * LegalMail só para importar o histórico de movimentações de um processo, sob demanda, no escritório do piloto
 * (linha única em legalmail_pilot). Webhook, caixa de intimações e chave de ingestão continuam retirados.
 */
export async function legalMailHistoryOfficeId(): Promise<string | null> {
  const [pilot] = await db.$queryRaw<{ organization_id: string }[]>`
    SELECT organization_id FROM legalmail_pilot WHERE singleton
  `;
  return pilot?.organization_id ?? null;
}

export async function isLegalMailHistoryOffice(organizationId: string): Promise<boolean> {
  return organizationId === (await legalMailHistoryOfficeId());
}

export async function canSyncLegalMailHistory(ctx: TenantContext): Promise<boolean> {
  return can(ctx, "integrations:manage") && can(ctx, "cases:write") && (await isLegalMailHistoryOffice(ctx.organizationId));
}

/** Compatibilidade para telas antigas: a ingestão de publicações foi retirada. */
export async function legalMailOfficeId(): Promise<string | null> { return null; }

export async function isLegalMailOffice(_organizationId: string): Promise<boolean> { return false; }

export async function canImportLegalMail(_ctx: TenantContext): Promise<boolean> { return false; }

export async function canReadLegalMailInFunc(_ctx: TenantContext): Promise<boolean> { return false; }
