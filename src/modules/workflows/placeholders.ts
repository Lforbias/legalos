import type { WorkflowTriggerKey } from "./schemas";

/** A regra grava {{gatilho}}; na tela a pessoa lê "[nome do processo]" (ou do prazo, da tarefa…). */
export const ITEM_NAME: Record<WorkflowTriggerKey, { noun: string; example: string }> = {
  CASE_CREATED: { noun: "nome do processo", example: "Ação de despejo" },
  DEADLINE_VALIDATED: { noun: "nome do prazo", example: "Contestação" },
  NOTICE_RECEIVED: { noun: "nome da intimação", example: "Intimação para audiência" },
  LEAD_WON: { noun: "nome do cliente", example: "Maria" },
  TASK_COMPLETED: { noun: "nome da tarefa", example: "Ligar para o cliente" },
  DOCUMENT_UPLOADED: { noun: "nome do documento", example: "procuracao.pdf" },
};

export const itemToken = (trigger: WorkflowTriggerKey) => `[${ITEM_NAME[trigger].noun}]`;

export function toScreen(text: string, trigger: WorkflowTriggerKey): string {
  return text.replaceAll("{{gatilho}}", itemToken(trigger));
}

export function toStored(text: string): string {
  return Object.values(ITEM_NAME).reduce((t, v) => t.replaceAll(`[${v.noun}]`, "{{gatilho}}"), text);
}
