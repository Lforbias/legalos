import type { StageKey } from "@/lib/comercial/stages";

export type StageFacts = { contacts: number; decisionMakers: number; hasNextAction: boolean };

/** O que precisa estar anotado para o negócio entrar na etapa. Vazio = pode avançar. */
export function missingForStage(stage: StageKey, f: StageFacts): string | null {
  if (stage === "DEMONSTRACAO" && f.contacts === 0) return "Cadastre um contato do escritório antes de ir para Demonstração.";
  if (stage === "PROPOSTA" && f.decisionMakers === 0) return "Marque quem decide (contato) antes de ir para Proposta.";
  if (stage === "NEGOCIACAO" && !f.hasNextAction) return "Marque o próximo retorno antes de ir para Negociação.";
  return null;
}

/** Compara "1.4.2" com "1.10"; falso quando alguma das duas não foi informada. */
export function isOlderVersion(current: string | null, minimum: string | null): boolean {
  if (!current || !minimum) return false;
  const a = current.split(".").map(Number), b = minimum.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

export const OVERVIEW_SECTIONS = { retencao: "Quem fica, mês a mês", grupos: "Comparar por plano", numeros: "Números", anotacoes: "Anotações do negócio", resumo: "Resumo do dia por e-mail" } as const;
export const TEAM_SIZES = ["Só eu", "2 a 5", "6 a 15", "16 ou mais"] as const;
