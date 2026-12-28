import { ACTS } from "@/lib/calc/prazos";
import type { CalcResult } from "@/lib/calc/num";

/** Endereço do "Novo prazo" já preenchido com o que a calculadora mostrou (a data é a mesma da tela, sem recalcular). */
export function deadlineLink(input: Record<string, unknown>, result: CalcResult, caseId: string | null): string | null {
  const act = ACTS.find((a) => a.key === input.actKey);
  const due = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(result.summary.find(([k]) => k === "VENCIMENTO")?.[1] ?? "");
  if (!act || !due) return null;
  const q = new URLSearchParams({
    titulo: act.label,
    ciencia: String(input.intimacao),
    dias: String(act.days),
    contagem: act.type,
    fatal: `${due[3]}-${due[2]}-${due[1]}`,
    memoria: (result.criteria ?? []).join("\n").slice(0, 2000),
  });
  if (caseId) q.set("processo", caseId);
  return `/prazos/novo?${q}`;
}
