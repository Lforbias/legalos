import { db } from "@/lib/db/client";
import { chargeBadgeLabel, needsChargeSignal, type ChargeFilter } from "@/lib/finance/charge-status";
import { assertCan, type TenantContext } from "@/server/context";
import type { Prisma } from "@prisma/client";

const OPEN_ASAAS = ["CREATING", "PENDING", "OVERDUE"];
const ISSUED_ASAAS = [...OPEN_ASAAS, "PAID"];
const OPEN_RECEIVABLE = { kind: "RECEIVABLE", status: { in: ["OPEN", "PARTIAL"] } } satisfies Prisma.FinanceEntryWhereInput;

/**
 * Fila de cobrança (lista e exportação): a receber em aberto com Pix/boleto Itaú pagável, cobrança Asaas aberta
 * ou boleto externo anotado no lançamento. Cancelada, expirada ou paga não conta.
 */
async function chargeRule(ctx: TenantContext, entryIds?: string[]) {
  const now = new Date();
  const org = ctx.organizationId;
  const [asaas, linked] = await Promise.all([
    db.feeCharge.findMany({
      where: { organizationId: org, status: { in: OPEN_ASAAS }, ...(entryIds ? { entryId: { in: entryIds } } : {}) },
      select: { entryId: true },
    }),
    db.financeEntry.findMany({
      where: { organizationId: org, ...OPEN_RECEIVABLE, boletoCode: null, boletoUrl: { not: null }, ...(entryIds ? { id: { in: entryIds } } : {}) },
      select: { id: true, boletoUrl: true },
    }),
  ]);
  // o boleto do Asaas também grava o link no lançamento; depois de cancelado/pago o link fica lá, mas não vale mais
  const dead = linked.length
    ? await db.feeCharge.findMany({
        where: { organizationId: org, status: { notIn: OPEN_ASAAS }, boletoUrl: { in: linked.map((e) => e.boletoUrl!) } },
        select: { boletoUrl: true },
      })
    : [];
  const deadUrls = new Set(dead.map((c) => c.boletoUrl));
  const staleIds = linked.filter((e) => deadUrls.has(e.boletoUrl)).map((e) => e.id);
  const asaasIds = [...new Set(asaas.map((c) => c.entryId))];
  // Pix vai pela relação (sem lista de ids); FeeCharge não tem relação no schema
  const openPix: Prisma.FeePixChargeWhereInput = { organizationId: org, status: "PENDING", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };

  const generated: Prisma.FinanceEntryWhereInput = {
    ...OPEN_RECEIVABLE,
    OR: [{ pixCharges: { some: openPix } }, { id: { in: asaasIds } }, { boletoCode: { not: null } }, { boletoUrl: { not: null }, id: { notIn: staleIds } }],
  };
  const missing: Prisma.FinanceEntryWhereInput = {
    ...OPEN_RECEIVABLE,
    pixCharges: { none: openPix },
    boletoCode: null,
    AND: [{ id: { notIn: asaasIds } }, { OR: [{ boletoUrl: null }, { id: { in: staleIds } }] }],
  };
  return { generated, missing };
}

export async function chargeGeneratedMap(ctx: TenantContext, entryIds: string[]): Promise<Record<string, boolean>> {
  assertCan(ctx, "finance:read");
  if (entryIds.length === 0) return {};
  const { generated } = await chargeRule(ctx, entryIds);
  const rows = await db.financeEntry.findMany({
    where: { AND: [{ organizationId: ctx.organizationId, id: { in: entryIds } }, generated] },
    select: { id: true },
  });
  const open = new Set(rows.map((r) => r.id));
  return Object.fromEntries(entryIds.map((id) => [id, open.has(id)]));
}

/**
 * Fluxo de caixa: cobrança emitida continua valendo depois da baixa. Pix/boleto Itaú pago ou ainda pagável,
 * Asaas pago ou aberto, ou boleto externo anotado. Cancelada e expirada sem pagamento não entram.
 */
export async function chargeIssuedMap(ctx: TenantContext, entryIds: string[]): Promise<Record<string, boolean>> {
  assertCan(ctx, "finance:read");
  if (entryIds.length === 0) return {};
  const now = new Date();
  const org = ctx.organizationId;
  const issuedPix: Prisma.FeePixChargeWhereInput = {
    organizationId: org,
    entryId: { in: entryIds },
    OR: [{ status: "PAID" }, { status: "PENDING", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
  };
  const [asaas, pix, withCode, linked] = await Promise.all([
    db.feeCharge.findMany({
      where: { organizationId: org, status: { in: ISSUED_ASAAS }, entryId: { in: entryIds } },
      select: { entryId: true },
    }),
    db.feePixCharge.findMany({ where: issuedPix, select: { entryId: true } }),
    db.financeEntry.findMany({
      where: { organizationId: org, id: { in: entryIds }, kind: "RECEIVABLE", boletoCode: { not: null } },
      select: { id: true },
    }),
    db.financeEntry.findMany({
      where: { organizationId: org, id: { in: entryIds }, kind: "RECEIVABLE", boletoCode: null, boletoUrl: { not: null } },
      select: { id: true, boletoUrl: true },
    }),
  ]);
  const dead = linked.length
    ? await db.feeCharge.findMany({
        where: { organizationId: org, status: { notIn: ISSUED_ASAAS }, boletoUrl: { in: linked.map((e) => e.boletoUrl!) } },
        select: { boletoUrl: true },
      })
    : [];
  const deadUrls = new Set(dead.map((c) => c.boletoUrl));
  const issued = new Set<string>([
    ...asaas.map((c) => c.entryId),
    ...pix.map((c) => c.entryId),
    ...withCode.map((e) => e.id),
    ...linked.filter((e) => !deadUrls.has(e.boletoUrl)).map((e) => e.id),
  ]);
  return Object.fromEntries(entryIds.map((id) => [id, issued.has(id)]));
}

/** Lançamentos cujo Pix Itaú venceu sem pagamento (antes ou depois de a conferência marcar como expirado). */
export async function expiredPixEntryIds(ctx: TenantContext, entryIds: string[]): Promise<Set<string>> {
  assertCan(ctx, "finance:read");
  if (entryIds.length === 0) return new Set();
  const rows = await db.feePixCharge.findMany({
    where: {
      organizationId: ctx.organizationId,
      entryId: { in: entryIds },
      kind: { in: ["COB", "COBV"] },
      OR: [{ status: "EXPIRED" }, { status: "PENDING", expiresAt: { lte: new Date() } }],
    },
    select: { entryId: true },
  });
  return new Set(rows.map((r) => r.entryId));
}

/** Texto do selo de cobrança por lançamento; vazio quando o lançamento não entra na fila de cobrança. */
export async function chargeLabels(ctx: TenantContext, entries: { id: string; kind: string; status: string }[]): Promise<Record<string, string>> {
  const ids = entries.filter((e) => needsChargeSignal(e.kind, e.status)).map((e) => e.id);
  const [generated, expired] = await Promise.all([chargeGeneratedMap(ctx, ids), expiredPixEntryIds(ctx, ids)]);
  return Object.fromEntries(ids.map((id) => [id, chargeBadgeLabel(Boolean(generated[id]), expired.has(id))]));
}

/** Recorte da lista de lançamentos. Os dois recortes olham só o que está a receber em aberto. */
export async function chargeFilterWhere(ctx: TenantContext, filter: ChargeFilter): Promise<Prisma.FinanceEntryWhereInput | null> {
  if (filter === "todas") return null;
  assertCan(ctx, "finance:read");
  const rule = await chargeRule(ctx);
  return filter === "gerada" ? rule.generated : rule.missing;
}
