// Acertos pequenos antes de gravar, para o LegalOS não recusar por detalhe.
import { randomUUID } from "node:crypto";

const CNJ = /^\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}$/;

export function ajustar(tool, args) {
  const a = { ...(args ?? {}) };
  const esquema = tool.inputSchema ?? {};
  // Campo de texto obrigatório que a IA não informou vai vazio, em vez de inventado.
  for (const k of esquema.required ?? []) {
    const p = esquema.properties?.[k];
    if (a[k] === undefined && p?.type === "string" && !p.enum) a[k] = k === "idempotencyKey" ? randomUUID() : "";
  }
  if (tool.name === "criar_processo" || tool.name === "propor_processo") {
    const numero = String(a.number ?? "").trim();
    const semCnj = !numero || /^[0\s.\-]*$/.test(numero) || /^0{7}/.test(numero) || !CNJ.test(numero);
    // Caso (antes do processo) não tem CNJ: o número fica vazio e a referência interna vai para "número antigo".
    if (a.nature !== "JUDICIAL" && semCnj) {
      if (numero && !/^[0\s.\-]*$/.test(numero) && !/^0{7}/.test(numero) && !a.legacyNumber) a.legacyNumber = numero;
      a.number = "";
      if (!a.nature) a.nature = "CASE";
    }
    // Caso ainda não foi distribuído nem tem valor da causa: não grava o que a IA preencheu por conta.
    if (a.nature === "CASE") a.distributedAt = "";
    if (/^0+([.,]0+)?$/.test(String(a.claimValue ?? ""))) a.claimValue = "";
    if (a.responsibleId && a.responsibleId === a.clientId) a.responsibleId = "";
    if (a.confidential === undefined) a.confidential = false;
    if (!a.status) a.status = "ACTIVE";
  }
  return a;
}
