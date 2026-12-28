/** De onde a pessoa veio, para o link de voltar levar à mesma tela (com a busca e os filtros). */
export type NavMemory = { last: string | null; lastApp: string | null; origins: Record<string, string> };

export const EMPTY_MEMORY: NavMemory = { last: null, lastApp: null, origins: {} };

const pathOf = (url: string) => url.split(/[?#]/)[0]!;

export function rememberUrl(memory: NavMemory, url: string): NavMemory {
  const path = pathOf(url);
  const lastApp = path === "/area-de-trabalho" || path.startsWith("/area-de-trabalho/") ? memory.lastApp : url;
  const previous = memory.last ? pathOf(memory.last) : null;
  // mesma tela (filtro, aba), volta de uma tela filha (editar) ou volta para onde se estava: a origem não muda
  const keep = !previous || previous === path || previous.startsWith(`${path}/`) || pathOf(memory.origins[previous] ?? "") === path;
  if (keep) return { last: url, lastApp, origins: memory.origins };
  const origins = Object.fromEntries(Object.entries(memory.origins).filter(([key]) => key !== path).slice(-30));
  origins[path] = memory.last!;
  return { last: url, lastApp, origins };
}

const ID = "[0-9a-f-]{36}";
const LABELS: [RegExp, string][] = [
  [/^\/alertas$/, "Central de alertas"],
  [/^\/processos$/, "Processos"],
  [new RegExp(`^/processos/${ID}$`), "Processo"],
  [/^\/clientes$/, "Clientes"],
  [new RegExp(`^/clientes/${ID}$`), "Cliente"],
  [/^\/tarefas$/, "Tarefas"],
  [/^\/agenda$/, "Agenda"],
  [/^\/gestao$/, "Quadros livres"],
  [/^\/prazos$/, "Prazos"],
  [/^\/equipe$/, "Equipe e horas"],
  [/^\/atendimento$/, "Conversas"],
  [/^\/crm$/, "CRM / Leads"],
  [/^\/financeiro$/, "Financeiro"],
  [/^\/financeiro\/lancamentos$/, "Lançamentos"],
  [/^\/financeiro\/faturas$/, "Faturas"],
  [/^\/notificacoes$/, "Notificações"],
  [/^\/dashboard$/, "Resumo do escritório"],
  [/^\/escritorio$/, "Lobby"],
  [/^\/escritorio\/juridico$/, "Jurídico"],
  [new RegExp(`^/area-de-trabalho/${ID}$`), "Pasta do cliente"],
];

/** Nome da tela de origem; `null` quando não é uma tela para a qual faça sentido voltar. */
export function originLabel(url: string): string | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  const params = new URLSearchParams(query);
  if (path === "/atendimento" && params.get("c")) return "Conversa";
  if (path === "/agenda" && params.get("tipos") === "TASK") return "Tarefas";
  return LABELS.find(([pattern]) => pattern.test(path!))?.[1] ?? null;
}
