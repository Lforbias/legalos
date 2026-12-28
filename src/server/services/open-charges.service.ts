import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { centsOf } from "@/lib/finance/chart";
import { notify } from "./notification.service";

/** Cobranças ainda pagáveis com valor acima do saldo do título (quitado, cancelado ou reduzido por baixa). */
export async function staleCharges(orgId: string, entryId: string) {
  const entry = await db.financeEntry.findFirst({ where: { id: entryId, organizationId: orgId, kind: "RECEIVABLE" }, select: { amount: true, paidAmount: true, status: true } });
  if (!entry) return { remaining: 0n, stale: [] };
  const remaining = entry.status === "CANCELED" ? 0n : centsOf(entry.amount) - centsOf(entry.paidAmount);
  const [asaas, itau] = await Promise.all([
    db.feeCharge.findMany({ where: { organizationId: orgId, entryId, status: { in: ["PENDING", "OVERDUE"] } }, select: { id: true, value: true, billingType: true } }),
    db.feePixCharge.findMany({ where: { organizationId: orgId, entryId, status: "PENDING", OR: [{ kind: { not: "COB" } }, { expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { id: true, value: true, kind: true } }),
  ]);
  const all = [
    ...asaas.map((c) => ({ id: c.id, value: c.value, provider: "asaas" as const, label: c.billingType === "PIX" ? "Pix Asaas" : "Boleto Asaas" })),
    ...itau.map((c) => ({ id: c.id, value: c.value, provider: "itau" as const, label: c.kind === "BOLECODE" ? "Boleto Itaú" : "Pix Itaú" })),
  ];
  return { remaining, stale: all.filter((c) => centsOf(c.value) > remaining) };
}

/** Quem decide sobre dinheiro: o dono, os administradores e quem tem `finance:manage`, só com acesso ativo. */
export async function moneyAlertRecipients(orgId: string): Promise<string[]> {
  const rows = await db.membership.findMany({
    where: { organizationId: orgId, status: "ACTIVE", user: { disabledAt: null }, role: { OR: [{ key: { in: ["OWNER", "ADMIN"] } }, { permissions: { has: "finance:manage" } }] } },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

/**
 * Cobrança (boleto/Pix) que continua pagável depois que o título foi quitado, cancelado ou reduzido por uma baixa.
 * Nada é cancelado no provedor sozinho: quem deu a baixa e a administração são avisados para cancelar (ou conferir).
 * Nunca lança erro: a baixa já está gravada.
 */
export async function warnOpenCharges(orgId: string, entryId: string, userId: string | null): Promise<void> {
  try {
    const { remaining, stale } = await staleCharges(orgId, entryId);
    if (!stale.length) return;
    const users = [...new Set([...(await moneyAlertRecipients(orgId)), ...(userId ? [userId] : [])])];
    const title = remaining <= 0n ? "Título quitado ou cancelado com cobrança ainda aberta: cancele o boleto/Pix" : "Baixa parcial com cobrança aberta no valor antigo: cancele e gere de novo";
    await notify(stale.flatMap((c) => users.map((u) => ({ organizationId: orgId, userId: u, kind: "finance", title, link: `/financeiro/lancamentos/${entryId}`, dedupeKey: `opencharge:${c.id}:${remaining}:${u}` }))));
  } catch (e) {
    logger.error("finance.open_charge_warn_failed", { orgId, entryId, error: e instanceof Error ? e.message : String(e) });
  }
}
