import { diffDays, todayYmd } from "@/lib/dates/ymd";
import { plural } from "@/lib/format/plural";

export function deadlineDue(dueYmd: string, status: string, tz: string): { state: "overdue" | "today" | "soon" | "ok" | "closed"; days: number } {
  if (status !== "DRAFT" && status !== "VALIDATED") return { state: "closed", days: 0 };
  const d = diffDays(dueYmd, todayYmd(tz));
  return { state: d < 0 ? "overdue" : d === 0 ? "today" : d <= 3 ? "soon" : "ok", days: d };
}

export const DUE_BADGE = { overdue: "danger", today: "warning", soon: "warning", ok: "neutral", closed: "neutral" } as const;
export const STATUS_TONE = { DRAFT: "warning", VALIDATED: "info", FULFILLED: "success", CANCELED: "neutral" } as const;

export function dueText(state: string, days: number): string {
  if (state === "overdue") return `Vencido há ${Math.abs(days)} ${plural(Math.abs(days), "dia", "dias")}`;
  if (state === "today") return "Vence hoje";
  if (state === "soon" && days === 1) return "Vence amanhã";
  if (state === "soon") return `Vence em ${days} ${plural(days, "dia", "dias")}`;
  return "";
}

/** Tarefa com vencimento passado: "24/12 · atrasada há 3 dias". Nulo quando não está atrasada. */
export function taskOverdueText(dueYmd: string, tz: string, now?: string): string | null {
  const late = diffDays(now ?? todayYmd(tz), dueYmd);
  if (late <= 0) return null;
  return `${dueYmd.slice(8)}/${dueYmd.slice(5, 7)} · atrasada há ${late} ${late === 1 ? "dia" : "dias"}`;
}
