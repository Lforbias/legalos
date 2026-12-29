import { addMonthsClamped } from "@/lib/finance/money";

export const COMMISSION_BASES = ["RECEIPT", "FULL"] as const;
export const COMMISSION_DUE_RULES = ["NEXT_MONTH", "SAME_DAY"] as const;

/** "5", "7,5" ou "12.25" → centésimos de por cento (500, 750, 1225). Vazio → null; inválido → undefined. */
export function parsePercent(raw: string): number | null | undefined {
  const t = raw.trim().replace("%", "").replace(",", ".");
  if (!t) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return undefined;
  const bps = Math.round(Number(t) * 100);
  return bps <= 10_000 ? bps : undefined;
}

export const commissionCents = (base: bigint, bps: number) => (base * BigInt(bps) + 5000n) / 10000n;

export function commissionDueDate(paidOn: string, rule: string, day: number): string {
  if (rule === "SAME_DAY") return paidOn;
  return addMonthsClamped(`${paidOn.slice(0, 7)}-${String(Math.min(28, Math.max(1, day))).padStart(2, "0")}`, 1);
}
