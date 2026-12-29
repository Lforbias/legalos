import { chargeFilter, needsChargeSignal, type ChargeFilter } from "@/lib/finance/charge-status";
import { isOverdue } from "@/lib/finance/money";

export const CASHFLOW_STATUS_FILTERS = ["todos", "aberto", "vencido", "parcial", "pago"] as const;
export const CASHFLOW_RECONCILE_FILTERS = ["todos", "conciliado", "nao"] as const;

export type CashflowStatusFilter = (typeof CASHFLOW_STATUS_FILTERS)[number];
export type CashflowReconcileFilter = (typeof CASHFLOW_RECONCILE_FILTERS)[number];
export type CashflowChargeFilter = ChargeFilter;

export type CashflowFilterRow = {
  status: string;
  dueDate: string;
  reconciled: boolean;
  kind: "RECEIVABLE" | "PAYABLE";
  clientId: string | null;
  counterparty: string | null;
  chargeGenerated?: boolean;
};

export type CashflowFilters = {
  status: CashflowStatusFilter;
  reconcile: CashflowReconcileFilter;
  clientId: string;
  supplier: string;
  charge?: CashflowChargeFilter;
};

export function cashflowChargeFilter(value?: string): CashflowChargeFilter {
  return chargeFilter(value);
}

export function cashflowStatusFilter(value?: string): CashflowStatusFilter {
  return (CASHFLOW_STATUS_FILTERS as readonly string[]).includes(value ?? "") ? (value as CashflowStatusFilter) : "todos";
}

export function cashflowReconcileFilter(value?: string): CashflowReconcileFilter {
  return (CASHFLOW_RECONCILE_FILTERS as readonly string[]).includes(value ?? "") ? (value as CashflowReconcileFilter) : "todos";
}

function matchesStatus(row: CashflowFilterRow, status: CashflowStatusFilter, today: string) {
  if (status === "todos") return true;
  if (status === "pago") return row.status === "PAID";
  if (status === "parcial") return row.status === "PARTIAL";
  if (status === "vencido") return isOverdue(row.status, row.dueDate, today);
  return row.status === "OPEN" || row.status === "PARTIAL";
}

/** Recorta a lista depois dos saldos. Cliente e fornecedor combinam com E. */
export function filterCashflowRows<T extends CashflowFilterRow>(rows: T[], filters: CashflowFilters, today: string): T[] {
  return rows.filter((row) => {
    if (!matchesStatus(row, filters.status, today)) return false;
    if (filters.reconcile === "conciliado" && !row.reconciled) return false;
    if (filters.reconcile === "nao" && row.reconciled) return false;
    if (filters.clientId && row.clientId !== filters.clientId) return false;
    if (filters.supplier && (row.kind !== "PAYABLE" || (row.counterparty ?? "") !== filters.supplier)) return false;
    const charge = filters.charge ?? "todas";
    if (charge !== "todas") {
      if (row.kind !== "RECEIVABLE") return false;
      // Sem cobrança: fila do que ainda falta emitir. Cobrança gerada: o Pix/boleto existiu, mesmo depois da baixa.
      if (charge === "sem" && (!needsChargeSignal(row.kind, row.status) || row.chargeGenerated)) return false;
      if (charge === "gerada" && !row.chargeGenerated) return false;
    }
    return true;
  });
}

export function cashflowClientOptions(rows: { clientId: string | null; clientName: string | null }[]) {
  const seen = new Map<string, string>();
  for (const row of rows) {
    if (row.clientId && row.clientName && !seen.has(row.clientId)) seen.set(row.clientId, row.clientName);
  }
  return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

export function cashflowSupplierOptions(rows: { kind: string; counterparty: string | null }[]) {
  return [...new Set(rows.filter((row) => row.kind === "PAYABLE" && row.counterparty).map((row) => row.counterparty!))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/** Mês vizinho (`AAAA-MM`), para os atalhos de anterior e próximo. */
export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mon - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Conta a abrir sem perguntar: a única ativa ou, sem nenhuma ativa, a única cadastrada. */
export function onlyCashflowAccount(accounts: { id: string; active: boolean }[]): string {
  const active = accounts.filter((account) => account.active);
  const candidates = active.length ? active : accounts;
  return candidates.length === 1 ? candidates[0]!.id : "";
}
