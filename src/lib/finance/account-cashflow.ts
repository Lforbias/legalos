import { fromCents } from "./money";

export type CashflowKind = "RECEIVABLE" | "PAYABLE";

export type CashflowMoveInput = {
  kind: CashflowKind;
  projectedCents: bigint;
  realCents: bigint;
};

export type CashflowAccumulated = {
  projectedAccumulated: string;
  realAccumulated: string;
};

/** Entrada soma; saída subtrai. */
export function signedCash(kind: CashflowKind, cents: bigint): bigint {
  return kind === "RECEIVABLE" ? cents : -cents;
}

/** Saldos acumulados depois de cada movimento, a partir dos saldos iniciais. */
export function accumulateCashflow(openingProjected: bigint, openingReal: bigint, moves: CashflowMoveInput[]): CashflowAccumulated[] {
  let projected = openingProjected;
  let real = openingReal;
  return moves.map((move) => {
    projected += signedCash(move.kind, move.projectedCents);
    real += signedCash(move.kind, move.realCents);
    return { projectedAccumulated: fromCents(projected), realAccumulated: fromCents(real) };
  });
}

export const CASHFLOW_PAGE_SIZES = [10, 15, 20, 25, 50, 100] as const;
export const CASHFLOW_PAGE_SIZE = 20;

export function cashflowPageSize(value?: string): number {
  const n = Number(value);
  return (CASHFLOW_PAGE_SIZES as readonly number[]).includes(n) ? n : CASHFLOW_PAGE_SIZE;
}

/** Recorta a página depois dos saldos acumulados, que continuam valendo para o mês inteiro. */
export function paginateCashflowRows<T>(rows: T[], pageInput: number, pageSize: number) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize) || 1);
  const page = Math.min(pages, Math.max(1, Math.trunc(pageInput) || 1));
  const start = (page - 1) * pageSize;
  return { items: rows.slice(start, start + pageSize), total, page, pages, pageSize };
}

export function monthRange(month: string): { from: string; to: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const nextYear = mon === 12 ? year + 1 : year;
  const nextMon = mon === 12 ? 1 : mon + 1;
  return { from: `${month}-01`, to: `${String(nextYear).padStart(4, "0")}-${String(nextMon).padStart(2, "0")}-01` };
}
