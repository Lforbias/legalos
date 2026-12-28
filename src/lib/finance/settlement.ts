/** Contas do acordo vigiado. Tudo em centavos (BigInt); datas em YYYY-MM-DD. */
import { addDays } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { fromCents } from "./money";

export const PENALTY_BASE_LABEL = { PARCELA: "sobre a parcela atrasada", SALDO: "sobre o saldo que falta pagar" } as const;
export type PenaltyBase = keyof typeof PENALTY_BASE_LABEL;

/** Percentual em pontos-base, arredondando meio centavo para cima. */
export const percentOf = (cents: bigint, bp: number): bigint => (cents * BigInt(bp) + 5000n) / 10000n;

/** "50", "12,5", "0,33" → pontos-base; null se inválido ou fora de (0, 100]. */
export function parsePercentBp(raw: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(raw.trim().replace(/\s*%$/, ""));
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return bp > 0 && bp <= 10000 ? bp : null;
}
export const formatBp = (bp: number) => `${(bp / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
export const centsBR = (cents: bigint) => formatMoneyBR(fromCents(cents));

export type Parcel = { number: number; dueDate: string; amountCents: bigint; paidOn: string | null };
export type ParcelState = "PAGA" | "PAGA_DEPOIS" | "ATRASADA" | "HOJE" | "A_VENCER";

export function parcelState(p: Parcel, today: string): ParcelState {
  if (p.paidOn) return p.paidOn > p.dueDate ? "PAGA_DEPOIS" : "PAGA";
  return p.dueDate < today ? "ATRASADA" : p.dueDate === today ? "HOJE" : "A_VENCER";
}

export const reportUntil = (dueDate: string, reportDays: number | null) => (reportDays === null ? null : addDays(dueDate, reportDays));

/** Multa calculada sobre o que está em atraso e não pago. "SALDO": uma vez, sobre tudo o que falta. */
export function overdueSummary(parcels: Parcel[], penaltyBp: number | null, base: PenaltyBase, today: string) {
  const late = parcels.filter((p) => parcelState(p, today) === "ATRASADA");
  const overdueCents = late.reduce((s, p) => s + p.amountCents, 0n);
  const balanceCents = parcels.filter((p) => !p.paidOn).reduce((s, p) => s + p.amountCents, 0n);
  const penaltyCents = !late.length || !penaltyBp ? 0n : base === "SALDO" ? percentOf(balanceCents, penaltyBp) : late.reduce((s, p) => s + percentOf(p.amountCents, penaltyBp), 0n);
  return { late, overdueCents, balanceCents, penaltyCents };
}
