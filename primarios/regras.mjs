// A regra combinada em 24/12/2026: tudo o que sai do escritório, prazo, dinheiro e exclusão
// pedem aprovação; tarefas internas executam. Na dúvida, pede aprovação.
const INTERNAS = new Set(["criar_tarefa", "atualizar_tarefa", "comentar_tarefa", "criar_checklist_tarefa", "criar_cartao", "atualizar_cartao", "mover_cartao"]);

/** "ler" | "propor" (o próprio LegalOS só grava depois de aprovado) | "executar" | "aprovar" */
export function regra(tool) {
  const a = tool.annotations ?? {};
  if (a.readOnlyHint === true) return "ler";
  if (INTERNAS.has(tool.name)) return "executar";
  if (tool.name.startsWith("propor_") && a.destructiveHint === false) return "propor";
  return "aprovar";
}
