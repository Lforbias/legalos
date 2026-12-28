import { addDays } from "@/lib/dates/ymd";

/** Endereços da Agenda usados pelos cartões de números: a lista aberta tem de ser a mesma que o número conta. */
const list = (params: Record<string, string>) => `/agenda?${new URLSearchParams({ visao: "lista", ...params })}`;

/** Tarefas em aberto de uma pessoa, sem limite de data. */
export const personTasksHref = (userId: string) => list({ tipos: "TASK", periodo: "todos", responsavel: userId });

/** Prazos em aberto de uma pessoa, de hoje até daqui a 7 dias. */
export const personWeekDeadlinesHref = (userId: string, today: string) => list({ tipos: "DEADLINE", data: today, ate: addDays(today, 7), responsavel: userId });

/** Destino de /tarefas: repassa `responsavel` e `atrasadas=1` para a Agenda. */
export function tasksHref(sp: { responsavel?: string | string[]; atrasadas?: string | string[] }, today: string): string {
  const who = typeof sp.responsavel === "string" ? sp.responsavel : "";
  return list({
    tipos: "TASK", periodo: "todos",
    ...(who ? { responsavel: who } : {}),
    // atrasada = vence antes de hoje; `atrasados=1` abre a seção inteira, não só os primeiros
    ...(sp.atrasadas === "1" ? { ate: addDays(today, -1), atrasados: "1" } : {}),
  });
}
