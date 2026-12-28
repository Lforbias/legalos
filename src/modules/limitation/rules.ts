/** Regras puras do relógio da prescrição (usadas no servidor e na tela). */
import { diffDays, formatYmd } from "@/lib/dates/ymd";

export const FACT_KINDS = ["TERMINATION", "OTHER"] as const;
export type FactKind = (typeof FACT_KINDS)[number];
export const FACT_LABEL: Record<FactKind, string> = { TERMINATION: "Saída do emprego (trabalhista)", OTHER: "Outro fato" };

export const SUGGESTION_BASIS = "Sugestão: data da saída + 2 anos (Constituição, art. 7º, XXIX). Não considera aviso prévio, suspensão ou interrupção, nem a perda mês a mês do que passa de 5 anos antes da ação. Um advogado precisa conferir.";

export const ALERT_MARKS = [7, 30, 60, 90] as const;

/** Só há sugestão para a saída do emprego. 29/02 vira 28/02 (a data mais cedo). */
export function suggestDeadline(kind: string, factDate: string): string | null {
  if (kind !== "TERMINATION") return null;
  const [y, m, d] = factDate.split("-");
  return `${Number(y) + 2}-${m}-${m === "02" && d === "29" ? "28" : d}`;
}

export function countdownText(effective: string | null, confirmed: boolean, today: string): string {
  if (!effective) return "Data limite para ajuizar ainda não definida";
  const left = diffDays(effective, today);
  const text = left < 0 ? `Prazo para ajuizar passou em ${formatYmd(effective)}` : left === 0 ? "Último dia para ajuizar" : left === 1 ? "Falta 1 dia para ajuizar" : `Faltam ${left} dias para ajuizar`;
  return confirmed ? text : `${text} (a confirmar)`;
}

export function countdownTone(effective: string | null, today: string): "danger" | "warning" | "neutral" {
  if (!effective) return "warning";
  const left = diffDays(effective, today);
  return left <= 30 ? "danger" : left <= 90 ? "warning" : "neutral";
}

/** Marco do aviso: 90, 60, 30, 7 dias ou "vencido". Antes dos 90 dias não há aviso. */
export function alertMark(effective: string, today: string): string | null {
  const left = diffDays(effective, today);
  if (left < 0) return "overdue";
  const mark = ALERT_MARKS.find((m) => left <= m);
  return mark ? String(mark) : null;
}
