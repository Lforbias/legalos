/** Ordena a fila de moderação: quanto mais sinais, mais em cima. Só sugere; a decisão é de quem modera. */
export function moderationSignals(text: string): string[] {
  const out: string[] = [];
  if (/https?:\/\/|www\./i.test(text)) out.push("tem link");
  if (/\b\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}\b/.test(text)) out.push("número de processo");
  if (/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/.test(text)) out.push("parece CPF");
  if (/\(?\b\d{2}\)?\s?9\d{4}-?\d{4}\b|[\w.+-]+@[\w-]+\.\w+/.test(text)) out.push("dado de contato");
  const letters = text.replace(/[^A-Za-zÀ-ú]/g, "");
  if (letters.length > 40 && letters.replace(/[^A-ZÀ-Ú]/g, "").length / letters.length > 0.6) out.push("quase tudo em maiúsculas");
  return out;
}

export const RINGS = { teste: "Teste", pioneiros: "Pioneiros", todos: "Todos" } as const;
export type Ring = keyof typeof RINGS;

/** Lista fechada de exames do agente; o texto do conserto fica no servidor, nunca vem da máquina. */
export const AGENT_CHECKS = {
  disco: { label: "Espaço em disco", fix: "Libere pelo menos 2 GB no computador (lixeira, downloads antigos)." },
  node: { label: "Versão do Node", fix: "Atualize o Node.js para a versão 20 ou mais nova e reinicie o Box." },
  relogio: { label: "Relógio do computador", fix: "Ative o ajuste automático de data e hora nas configurações do sistema." },
  memoria: { label: "Memória livre", fix: "Feche programas pesados ou reinicie o computador." },
} as const;
export type AgentCheck = { id: keyof typeof AGENT_CHECKS; ok: boolean };

export type Answer = { text: string; href: string };
export const QUESTIONS = [
  { key: "novos", match: /(novos?|entr(ou|aram)|cadastr).*(escritorio|cliente)|escritorio.*(novos?|entr)/, ask: "Quantos escritórios entraram nos últimos 30 dias?" },
  { key: "pagando", match: /pagando|pagantes|assinantes/, ask: "Quantos escritórios estão pagando?" },
  { key: "teste", match: /em teste|trial|testando/, ask: "Quantos estão em teste?" },
  { key: "atraso", match: /atras|inadimpl|devendo/, ask: "Quantos estão com pagamento atrasado?" },
  { key: "parados", match: /sem usar|parad|inativ|sumid/, ask: "Quantos não usam há 7 dias?" },
  { key: "reportes", match: /reporte|problema|bug|sugest/, ask: "Quantos reportes estão abertos?" },
  { key: "usuarios", match: /usuario|pessoas/, ask: "Quantos usuários ativos existem?" },
] as const;
export const matchQuestion = (q: string) => QUESTIONS.find((x) => x.match.test(q.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase())) ?? null;
