import { EPROC_CASE_SYNC_COURTS } from "@/lib/robots/eproc/targets";
import type { LinkAccessRow, LinkCourtRow } from "@/server/services/court-linkage.service";
import { plural } from "@/lib/format/plural";

/**
 * Estado de um tribunal para a tela: um selo, uma frase e no máximo um botão principal. Função pura (sem navegador).
 * O estado sai primeiro dos acessos (o que está acontecendo agora) e só depois do diagnóstico do servidor.
 */
export type CourtGroup = "resolve" | "progress" | "ok" | "djen";
export type SyncMode = "pje-acervo" | "eproc-import" | "eproc-batch";
export type CourtAction =
  | { kind: "enable"; label: string; targets: string[] }
  | { kind: "configure"; label: string; href: string }
  | { kind: "reconnect"; label: string; accesses: { id: string; system: string }[] }
  | { kind: "fix"; label: string; href: string }
  | { kind: "sync"; label: string; accessId: string; mode: SyncMode }
  | { kind: "see"; label: string };
export type CourtStatus = { group: CourtGroup; tone: "success" | "info" | "warning" | "danger" | "neutral"; badge: string; text: string; action: CourtAction | null };
/**
 * `enabled`: ligação direta liberada para o escritório; `hasPjeIdentity`: a pessoa já tem a credencial única do PJe;
 * `hasDjen`: há OAB/monitoramento do Diário cadastrado; `uncovered`: processos sem nenhuma fonte, por tribunal (a mesma
 * conta da aba Início).
 */
export type CourtEnv = { enabled: boolean; hasPjeIdentity: boolean; hasDjen: boolean; uncovered: Record<string, number> };

/** Como está o Diário: nunca é "Rodando" se algum monitoramento ainda não fez a primeira busca. */
export function diaryState(d: { djenMonitors: number; djenStalled: string[]; djenPending: string[] }): { tone: "ok" | "warn" | "bad"; value: string; hint: string } {
  if (!d.djenMonitors) return { tone: "warn", value: "Sem OAB", hint: "cadastre a OAB" };
  if (d.djenStalled.length) return { tone: "bad", value: "Com falha", hint: `parado: ${d.djenStalled.join(", ")}` };
  if (d.djenPending.length) return { tone: "warn", value: "Aguardando primeira busca", hint: d.djenPending.join(", ") };
  return { tone: "ok", value: "Rodando", hint: `${d.djenMonitors} ${plural(d.djenMonitors, "monitoramento", "monitoramentos")}` };
}

const BASE = "/escritorio/juridico/fontes";
const BUSY = ["PENDING", "CONNECTING", "SYNCING"];
const BROKEN = ["NEEDS_ACTION", "ERROR"];

/** Os textos do servidor ainda citam os nomes antigos de abas e botões. */
export const plainText = (text: string) => text
  .replaceAll("Acessos e credenciais", "Certificado e autenticador")
  .replaceAll("Importar e sincronizar acervo", "Buscar meus processos")
  .replaceAll(" (worker)", "");

/** Chave do acesso no painel de certificado (`?editar=`): no PJe o conector se chama "pje-portal", não "pje". */
export const accessKey = (adapterOrSystem: string, target: string) => `${adapterOrSystem === "pje" ? "pje-portal" : adapterOrSystem}:${target}`;

export const surfaceOf = (system: string) => (system === "eproc-portal" ? "evolution-eproc" : "evolution");

/** O que o botão "Buscar" faz para este acesso; `null` quando o robô só confirma o login. */
export function syncModeOf(court: string, access: Pick<LinkAccessRow, "system" | "target">, monitored: number): SyncMode | null {
  if (access.system === "pje") return /^trt\d{1,2}-[12]g$/.test(access.target) ? "pje-acervo" : null;
  if (access.system !== "eproc-portal") return null;
  // sem processo cadastrado não há lote: no TJSP a primeira busca é a importação do acervo
  if (access.target === "tjsp-1g" && !monitored) return "eproc-import";
  return EPROC_CASE_SYNC_COURTS.has(court) && monitored ? "eproc-batch" : null;
}

const owners = (list: LinkAccessRow[]) => [...new Set(list.map((a) => a.ownerName))].join(", ");

export function courtStatus(row: LinkCourtRow, env: CourtEnv): CourtStatus {
  const status = directStatus(row, env);
  if (status.group !== "djen") return status;
  // "só pelo Diário" só vale quando o Diário alcança os processos; parado, pendente ou de outra OAB não conta
  const uncovered = env.uncovered[row.court] ?? 0;
  if (!uncovered && (env.hasDjen || !row.cases || row.monitored)) return status;
  return {
    group: "resolve", tone: "danger", badge: "Sem fonte",
    text: env.hasDjen
      ? `${uncovered} ${plural(uncovered, "processo", "processos")} daqui sem nenhuma fonte: o Diário não está cobrindo (monitoramento parado, aguardando a primeira busca ou de outra OAB).`
      : "Nada acompanha estes processos hoje. Cadastre a OAB de quem atua para receber as publicações do Diário.",
    action: { kind: "configure", label: env.hasDjen ? "Ver o Diário" : "Cadastrar OAB", href: "/integracoes" },
  };
}

/** O robô está parado de propósito até a hora marcada (a mensagem vem do robô). */
export const isWaitingRetry = (message: string | null | undefined) => /Nova tentativa automática a partir de/.test(message ?? "");

/** Estado pela ligação direta; o grupo "djen" quer dizer que ela não traz os processos. */
function directStatus(row: LinkCourtRow, env: CourtEnv): CourtStatus {
  const s = (group: CourtGroup, tone: CourtStatus["tone"], badge: string, text: string, action: CourtAction | null = null): CourtStatus => ({ group, tone, badge, text: plainText(text), action });
  if (row.automation === "none" || !row.connectors.length) return s("djen", "neutral", "Só pelo Diário", "Não há ligação direta. As publicações chegam pelo Diário.");

  const configure: CourtAction = { kind: "configure", label: "Configurar", href: `${BASE}?aba=acessos&tribunal=${row.court}` };
  const loginOnly = row.automation === "login";
  const loginNote = "Ligar só confirma o acesso; as publicações chegam pelo Diário.";
  // o e-SAJ só testa o login e fica em "Opções avançadas": não decide o estado do tribunal
  const accesses = row.accesses.filter((a) => a.system !== "esaj");

  if (!accesses.length) {
    if (!env.enabled) return s("djen", "neutral", "Só pelo Diário", "A ligação direta com os tribunais ainda não está liberada para o seu escritório.");
    const pje = row.connectors.filter((c) => c.system === "pje");
    const oneClick = row.automation !== "eproc" && pje.length > 0 && env.hasPjeIdentity;
    const action: CourtAction = oneClick
      ? { kind: "enable", label: pje.length > 1 ? "Ligar 1º e 2º grau" : "Ligar", targets: pje.map((c) => `${row.court.toLowerCase()}-${c.degree}g`) }
      : configure;
    if (loginOnly) return s("djen", "neutral", "Só pelo Diário", loginNote, action);
    return s("resolve", "warning", "Falta ligar", oneClick ? "Usa o certificado que você já cadastrou." : "Pede o certificado A1 e a chave do autenticador deste tribunal.", action);
  }

  const on = accesses.filter((a) => a.enabled);
  if (!on.length) {
    const blocked = accesses.find((a) => a.status === "NEEDS_ACTION" && /bloque/i.test(a.statusMessage ?? ""));
    if (blocked) return s("resolve", "danger", "Bloqueado", `Acesso desligado. ${blocked.statusMessage}`, env.enabled && blocked.mine ? { kind: "reconnect", label: "Religar", accesses: [{ id: blocked.id, system: blocked.system }] } : null);
    const mine = accesses.filter((a) => a.mine);
    const action: CourtAction | null = env.enabled && mine.length ? { kind: "reconnect", label: "Religar", accesses: mine.map((a) => ({ id: a.id, system: a.system })) } : null;
    return s("resolve", "neutral", "Desligado", mine.length ? "O acesso existe, mas está desligado." : `Acesso desligado, de ${owners(accesses)}.`, action);
  }

  if (row.diagnosis.title.startsWith("Na fila há")) return s("resolve", "danger", "Parado na fila", "A busca automática não começou. Avise o suporte.");

  const broken = on.filter((a) => BROKEN.includes(a.status));
  if (broken.length) {
    const mine = broken.find((a) => a.mine);
    const reason = row.diagnosis.tone === "error" ? row.diagnosis.detail : broken[0]!.statusMessage ?? "O tribunal não aceitou o acesso.";
    if (!mine) return s("resolve", "danger", "Não entrou", `Ligado por outro usuário (${owners(broken)}). ${reason}`);
    return s("resolve", "danger", "Não entrou", reason, env.enabled ? { kind: "fix", label: "Corrigir acesso", href: `${BASE}?aba=acessos&editar=${accessKey(mine.system, mine.target)}` } : null);
  }

  const busy = on.filter((a) => BUSY.includes(a.status));
  if (busy.length) {
    if (busy.every((a) => isWaitingRetry(a.statusMessage))) return s("progress", "info", "Aguardando nova tentativa", busy[0]!.statusMessage!);
    return busy.some((a) => a.status === "SYNCING")
      ? s("progress", "info", "Buscando processos", "Estamos trazendo os processos. Pode sair desta tela.")
      : s("progress", "info", "Testando o acesso", "Leva alguns minutos. Pode sair desta tela.");
  }

  if (row.diagnosis.title === "Esperando uma pessoa") return s("resolve", "warning", "O tribunal pede uma ação", row.diagnosis.detail, { kind: "see", label: "Ver o que fazer" });
  if (row.diagnosis.tone === "error") return s("resolve", "danger", "Falhou", `${row.diagnosis.title}. ${row.diagnosis.detail}`, { kind: "see", label: "Ver o que fazer" });

  const connected = on.filter((a) => a.status === "CONNECTED");
  if (!connected.length) return s("resolve", "danger", "Não entrou", row.diagnosis.detail);
  const notMine = connected.some((a) => a.mine) ? "" : ` Ligado por outro usuário (${owners(connected)}).`;
  if (loginOnly) return s("djen", "neutral", "Acesso confirmado", `Neste tribunal o robô só confirma o login; as publicações chegam pelo Diário.${notMine}`);

  let sync: Extract<CourtAction, { kind: "sync" }> | null = null;
  for (const a of connected) {
    const mode = env.enabled && a.mine ? syncModeOf(row.court, a, row.monitored) : null;
    if (mode) { sync = { kind: "sync", label: "Buscar processos", accessId: a.id, mode }; break; }
  }

  if (row.failed) return s("resolve", "warning", "Parcial", `${row.failed} ${plural(row.failed, "processo", "processos")} ${plural(row.failed, "falhou", "falharam")} na última busca${row.never ? ` e ${row.never} ${plural(row.never, "ainda não foi buscado", "ainda não foram buscados")}` : ""}.${notMine}`, { kind: "see", label: "Ver processos com problema" });
  if (row.monitored && row.never === row.monitored) return s("resolve", "warning", "Pronto para buscar", `O acesso funciona, mas os processos ${plural(row.never, "ainda não foi buscado", "ainda não foram buscados")}.${notMine}`, sync);
  if (row.never) return s("resolve", "warning", "Parcial", `${row.never} ${plural(row.never, "processo", "processos")} ${plural(row.never, "ainda não foi buscado", "ainda não foram buscados")}.${notMine}`, sync ?? { kind: "see", label: "Ver processos com problema" });
  if (row.stale) return s("resolve", "warning", "Dados parados", `${row.stale} ${plural(row.stale, "processo", "processos")} sem atualização há mais de ${row.staleDays ?? 7} dias.${notMine}`, sync);
  if (!row.monitored) {
    const first = sync && !connected.some((a) => a.lastSyncAt);
    return first
      ? s("resolve", "warning", "Pronto para buscar", "O acesso funciona. Busque os processos que você tem neste tribunal.", sync)
      : s("ok", "success", "Acesso funcionando", `Não há processo ativo deste tribunal para acompanhar.${notMine}`);
  }
  return s("ok", "success", "Funcionando", `${row.diagnosis.detail}${notMine}`);
}

export const GROUP_LABEL: Record<CourtGroup, string> = { resolve: "Resolver", progress: "Em andamento", ok: "Funcionando", djen: "Só pelo Diário" };
