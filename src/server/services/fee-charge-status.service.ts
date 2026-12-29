import { db } from "@/lib/db/client";
import type { ChargeFilter } from "@/lib/finance/charge-status";
import { assertCan, type TenantContext } from "@/server/context";
import type { Prisma } from "@prisma/client";

const OPEN_ASAAS = ["CREATING", "PENDING", "OVERDUE"] as const;

/** Lançamentos com Pix/boleto Itaú ou cobrança Asaas ainda pagável. Cancelada, expirada ou paga não conta. */
export async function openChargeEntryIds(ctx: TenantContext, entryIds?: string[]): Promise<Set<string>> {
  assertCan(ctx, "finance:read");
  if (entryIds && entryIds.length === 0) return new Set();
  const now = new Date();
  const scoped = entryIds ? { entryId: { in: entryIds } } : {};
  const [pix, asaas] = await Promise.all([
    db.feePixCharge.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: "PENDING",
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        ...scoped,
      },
      select: { entryId: true },
    }),
    db.feeCharge.findMany({
      where: { organizationId: ctx.organizationId, status: { in: [...OPEN_ASAAS] }, ...scoped },
      select: { entryId: true },
    }),
  ]);
  return new Set([...pix, ...asaas].map((row) => row.entryId));
}

export async function chargeGeneratedMap(ctx: TenantContext, entryIds: string[]): Promise<Record<string, boolean>> {
  const open = await openChargeEntryIds(ctx, entryIds);
  return Object.fromEntries(entryIds.map((id) => [id, open.has(id)]));
}

/** Recorte da lista de lançamentos. Sem cobrança = a receber em aberto ainda sem Pix/boleto pagável. */
export async function chargeFilterWhere(ctx: TenantContext, filter: ChargeFilter): Promise<Prisma.FinanceEntryWhereInput | null> {
  if (filter === "todas") return null;
  const ids = [...(await openChargeEntryIds(ctx))];
  if (filter === "gerada") return { id: { in: ids } };
  return { kind: "RECEIVABLE", status: { in: ["OPEN", "PARTIAL"] }, id: { notIn: ids } };
}
