/** Frase curta que explica por que o negócio está parado. */
export function staleReason(d: { idleDays: number; neverContacted: boolean; idle: boolean; noNextStep: boolean }): string {
  const n = `${d.idleDays} ${d.idleDays === 1 ? "dia" : "dias"}`;
  return [d.idle ? (d.neverContacted ? `sem nenhum contato há ${n}` : `sem contato há ${n}`) : null, d.noNextStep ? "sem próximo passo" : null].filter(Boolean).join(" · ");
}
