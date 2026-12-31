/** Próximo passo sugerido por etapa do funil, e o menor plano que comporta a equipe. */
export const FOLLOW_UP: Record<string, { days: number; note: string }> = {
  IDENTIFICADO: { days: 1, note: "Conferir o contato de quem decide" },
  QUALIFICADO: { days: 1, note: "Fazer o primeiro contato" },
  CONTATO: { days: 3, note: "Retornar e oferecer demonstração" },
  DEMONSTRACAO: { days: 2, note: "Enviar a proposta" },
  PROPOSTA: { days: 3, note: "Perguntar se ficou alguma dúvida na proposta" },
  NEGOCIACAO: { days: 2, note: "Fechar as condições" },
};

export function fittingPlan<T extends { maxUsers: number | null; priceCents: number | null }>(plans: T[], users: number): T | null {
  if (!Number.isInteger(users) || users < 1) return null;
  return plans.filter((p) => p.priceCents != null && (p.maxUsers == null || p.maxUsers >= users)).sort((a, b) => a.priceCents! - b.priceCents!)[0] ?? null;
}
