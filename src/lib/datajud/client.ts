import { parseCnj } from "@/lib/validation/br-documents";
import { GRAU_LABELS, grauLabel } from "./labels";

const UF = ["ac", "al", "ap", "am", "ba", "ce", "dft", "es", "go", "ma", "mt", "ms", "mg", "pa", "pb", "pr", "pe", "pi", "rj", "rn", "rs", "ro", "rr", "sc", "se", "sp", "to"];

/** Alias do índice público do DataJud a partir dos campos J e TR do número CNJ. Retorna null quando o tribunal não é coberto. */
export function datajudAlias(cnj: string): string | null {
  const p = parseCnj(cnj);
  if (!p) return null;
  const tr = Number(p.court);
  switch (p.segment) {
    case "3":
      return "stj";
    case "4":
      return tr >= 1 && tr <= 6 ? `trf${tr}` : null;
    case "5":
      return tr === 0 ? "tst" : tr >= 1 && tr <= 24 ? `trt${tr}` : null;
    case "6":
      return tr >= 1 && tr <= 27 ? `tre-${UF[tr - 1] === "dft" ? "df" : UF[tr - 1]}` : null;
    case "8":
      return tr >= 1 && tr <= 27 ? `tj${UF[tr - 1]}` : null;
    default:
      return null;
  }
}

/** `variant`: só os complementos da tabela do CNJ (sem o grau), para distinguir andamentos de mesmo código e horário. */
export type DatajudMovement = { code: number | null; name: string; at: Date; complements: string[]; variant?: string };
/** `updatedAt`: até quando a base do CNJ está atualizada para este registro (ISO), quando o CNJ informa. */
export type DatajudInstance = { grau: string | null; classe: string | null; orgaoJulgador: string | null; movements: number; updatedAt?: string | null };
export type DatajudResult = {
  alias: string;
  found: boolean;
  classe: string | null;
  orgaoJulgador: string | null;
  grau: string | null;
  assuntos: string[];
  ajuizadoEm: Date | null;
  movements: DatajudMovement[];
  /** Um item por registro devolvido (1º grau, 2º grau, juizado…). */
  instances?: DatajudInstance[];
  /** Preenchido quando o CNJ devolveu só parte dos dados: o que veio vale, mas pode faltar andamento. */
  warning?: string | null;
};

export type DatajudErrorCode = "TIMEOUT" | "NETWORK" | "AUTH" | "RATE_LIMIT" | "UNAVAILABLE" | "INVALID_RESPONSE" | "CONFIG";
export class DatajudError extends Error {
  constructor(message: string, readonly code: DatajudErrorCode = "CONFIG", readonly retryable = false) { super(message); this.name = "DatajudError"; }
}

/** Tempos das consultas. O CNJ é lento e recusa consultas quando está cheio: vale esperar e tentar de novo. */
export type DatajudRequestOptions = {
  /** Teto da consulta inteira, somando tentativas e esperas. */
  totalMs?: number;
  /** Teto de cada tentativa. */
  attemptMs?: number;
  /** Espera antes de cada nova tentativa; o tamanho da lista define quantas novas tentativas existem. */
  delaysMs?: number[];
};
const BACKGROUND: Required<DatajudRequestOptions> = { totalMs: 300_000, attemptMs: 150_000, delaysMs: [5_000, 15_000, 30_000, 60_000, 60_000] };

const PARTIAL_WARNING = "O CNJ devolveu apenas parte dos dados desta consulta. O que chegou foi importado; o sistema vai consultar de novo para completar.";
const BUSY = "O DataJud está sobrecarregado e recusou a consulta (fila cheia no CNJ).";

/** Só mensagens fixas: respostas do provedor e credenciais nunca chegam à interface/auditoria. */
async function attemptDatajud(alias: string, key: string, body: object, timeoutMs: number, allowPartial: boolean): Promise<{ json: unknown; partial: boolean }> {
  try {
    const res = await fetch(`${baseUrl()}/api_publica_${alias}/_search`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `APIKey ${key}` },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), cache: "no-store",
    });
    if (res.status === 403) throw new DatajudError("O DataJud recusou o acesso à API. Confira a chave e as permissões de acesso do servidor.", "AUTH");
    if (res.status === 401) throw new DatajudError("O DataJud recusou a chave configurada. Confira a chave pública vigente do CNJ em Integrações.", "AUTH");
    if (res.status === 429) throw new DatajudError("O DataJud limitou as consultas (HTTP 429).", "RATE_LIMIT", true);
    if (!res.ok) {
      if ((await res.text().catch(() => "")).includes("es_rejected_execution_exception")) throw new DatajudError(BUSY, "UNAVAILABLE", true);
      if (res.status === 504) throw new DatajudError("O servidor do CNJ demorou demais para responder (HTTP 504).", "TIMEOUT", true);
      throw new DatajudError(`O DataJud está indisponível para esta consulta (HTTP ${res.status}).`, "UNAVAILABLE", res.status === 502 || res.status === 503);
    }
    let json: unknown;
    try { json = await res.json(); }
    catch (e) {
      if (e instanceof Error && ["TimeoutError", "AbortError"].includes(e.name)) throw e;
      throw new DatajudError("O DataJud retornou uma resposta inválida. Nenhum andamento foi importado.", "INVALID_RESPONSE");
    }
    const data = json as { hits?: { hits?: unknown }; timed_out?: boolean; _shards?: { failed?: number; failures?: unknown } } | null;
    if (!data || !Array.isArray(data.hits?.hits)) throw new DatajudError("O DataJud retornou uma resposta inválida. Nenhum andamento foi importado.", "INVALID_RESPONSE");
    const partial = Boolean(data.timed_out) || (data._shards?.failed ?? 0) > 0;
    // Parcial e vazio não prova que o processo não existe: é falha, não "não encontrado".
    if (partial && (!allowPartial || data.hits.hits.length === 0)) {
      if (JSON.stringify(data._shards?.failures ?? "").includes("es_rejected_execution_exception")) throw new DatajudError(BUSY, "UNAVAILABLE", true);
      throw new DatajudError("O DataJud retornou dados incompletos; a consulta não foi concluída.", "UNAVAILABLE", true);
    }
    return { json, partial };
  } catch (e) {
    if (e instanceof DatajudError) throw e;
    if (e instanceof Error && ["TimeoutError", "AbortError"].includes(e.name)) throw new DatajudError("O DataJud não respondeu dentro do tempo de espera.", "TIMEOUT", true);
    throw new DatajudError("Não foi possível conectar ao DataJud. Confira a conexão do servidor com o CNJ.", "NETWORK", true);
  }
}

/** Repete falhas passageiras (tempo esgotado, rede, 429, 502, 503, 504, fila cheia) com espera crescente até o teto. */
async function requestDatajud(alias: string, key: string, body: object, opts: DatajudRequestOptions = {}, allowPartial = false) {
  const { totalMs, attemptMs, delaysMs } = { ...BACKGROUND, ...opts };
  const deadline = Date.now() + totalMs;
  for (let attempt = 0; ; attempt++) {
    try {
      return await attemptDatajud(alias, key, body, Math.max(1, Math.min(attemptMs, deadline - Date.now())), allowPartial);
    } catch (e) {
      if (!(e instanceof DatajudError) || !e.retryable) throw e;
      const wait = delaysMs[attempt];
      if (wait === undefined || Date.now() + wait >= deadline) {
        throw new DatajudError(attempt ? `${e.message} Foram ${attempt + 1} tentativas sem sucesso.` : e.message, e.code, true);
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/**
 * Chave pública da API do DataJud, divulgada pelo CNJ para qualquer pessoa (não é segredo nem é por escritório).
 * Vale para todos os escritórios. Se o CNJ trocar a chave, basta definir DATAJUD_API_KEY no servidor.
 */
export const DATAJUD_PUBLIC_KEY = "TXpyMllLSUJIOW84aDU4bldtY2M6ZnQxaTN0WkxRcENaanQzWU9aRGw2dw==";

export function datajudApiKey(): string {
  return process.env.DATAJUD_API_KEY?.trim() || DATAJUD_PUBLIC_KEY;
}
const baseUrl = () => (process.env.DATAJUD_BASE_URL?.trim() || "https://api-publica.datajud.cnj.jus.br").replace(/\/$/, "");

type Raw = { hits?: { hits?: { _source?: Record<string, unknown> }[] } };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const toDate = (v: unknown): Date | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

function parseSource(src: Record<string, unknown>) {
  const movs = Array.isArray(src.movimentos) ? (src.movimentos as Record<string, unknown>[]) : [];
  const movements: DatajudMovement[] = [];
  for (const m of movs) {
    const at = toDate(m.dataHora);
    const name = str(m.nome);
    if (!at || !name) continue;
    const comps = Array.isArray(m.complementosTabelados) ? (m.complementosTabelados as Record<string, unknown>[]).map((c) => str(c.nome) ?? str(c.descricao)).filter((x): x is string => Boolean(x)) : [];
    movements.push({ code: typeof m.codigo === "number" ? m.codigo : null, name, at, complements: comps });
  }
  return {
    classe: str((src.classe as Record<string, unknown> | undefined)?.nome),
    orgaoJulgador: str((src.orgaoJulgador as Record<string, unknown> | undefined)?.nome),
    grau: str(src.grau),
    assuntos: Array.isArray(src.assuntos) ? (src.assuntos as Record<string, unknown>[]).map((a) => str(a.nome)).filter((x): x is string => Boolean(x)) : [],
    ajuizadoEm: toDate(src.dataAjuizamento),
    updatedAt: toDate(src.dataHoraUltimaAtualizacao)?.toISOString() ?? null,
    movements,
  };
}

/** Interpreta a resposta da API (função pura, testável). O mesmo número pode ter um registro por grau: lê todos. */
export function parseDatajudResponse(alias: string, raw: unknown): DatajudResult {
  const parsed = ((raw as Raw)?.hits?.hits ?? []).flatMap((h) => (h?._source ? [parseSource(h._source)] : []));
  if (!parsed.length) return { alias, found: false, classe: null, orgaoJulgador: null, grau: null, assuntos: [], ajuizadoEm: null, movements: [], instances: [] };
  // O registro com o andamento mais recente representa a situação atual do processo.
  const latest = (p: (typeof parsed)[number]) => p.movements.reduce((max, m) => Math.max(max, m.at.getTime()), 0);
  const main = parsed.reduce((best, p) => (latest(p) > latest(best) ? p : best));
  const byKey = new Map<string, DatajudMovement>();
  for (const p of parsed) {
    for (const m of p.movements) {
      const complements = parsed.length > 1 ? [grauLabel(p.grau), ...m.complements] : m.complements;
      const variant = variantOf(m.complements);
      const id = `${movementKey(m)}|${variant}`;
      if (!byKey.has(id)) byKey.set(id, { ...m, complements, variant });
    }
  }
  return {
    alias,
    found: true,
    classe: main.classe,
    orgaoJulgador: main.orgaoJulgador,
    grau: main.grau,
    assuntos: [...new Set(parsed.flatMap((p) => p.assuntos))],
    ajuizadoEm: parsed.map((p) => p.ajuizadoEm).filter((d): d is Date => Boolean(d)).sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
    movements: [...byKey.values()],
    instances: parsed.map((p) => ({ grau: p.grau, classe: p.classe, orgaoJulgador: p.orgaoJulgador, movements: p.movements.length, updatedAt: p.updatedAt })),
  };
}

/** Consulta um processo na API pública do DataJud. Envia SOMENTE o número do processo. Nunca registra a chave. */
export async function fetchDatajud(cnj: string, configuredKey?: string | null, opts?: DatajudRequestOptions): Promise<DatajudResult> {
  const key = configuredKey ?? datajudApiKey();
  if (!key) throw new DatajudError("A consulta ao DataJud não está configurada neste sistema (falta DATAJUD_API_KEY).");
  const alias = datajudAlias(cnj);
  const p = parseCnj(cnj);
  if (!alias || !p) throw new DatajudError("Este tribunal não é coberto pelo DataJud (ramos Estadual, Federal, Trabalho, Eleitoral, STJ e TST).");
  const digits = `${p.sequence}${p.check}${p.year}${p.segment}${p.court}${p.origin}`;
  const body = { size: 20, query: { match: { numeroProcesso: digits } } };
  const { json, partial } = await requestDatajud(alias, key, body, opts, true);
  const result = { ...parseDatajudResponse(alias, json), warning: partial ? PARTIAL_WARNING : null };

  // Quem passou pelo 2º grau pode ter subido: o número é o mesmo no TST (Trabalho) e no STJ (Estadual e Federal).
  const superior = p.segment === "5" && alias !== "tst" ? "tst" : p.segment === "4" || p.segment === "8" ? "stj" : null;
  if (!superior || !result.instances?.some((i) => i.grau === "G2")) return result;
  try {
    // prazo curto: o que veio do tribunal de origem não pode ficar preso esperando o superior
    const up = await requestDatajud(superior, key, body, { totalMs: 90_000, attemptMs: 60_000, delaysMs: [5_000], ...opts }, true);
    const hits = [...((json as Raw).hits?.hits ?? []), ...((up.json as Raw).hits?.hits ?? [])];
    return { ...parseDatajudResponse(alias, { hits: { hits } }), warning: partial || up.partial ? PARTIAL_WARNING : null };
  } catch (e) {
    if (!(e instanceof DatajudError)) throw e;
    return { ...result, warning: `Os andamentos do tribunal de origem foram importados, mas a consulta ao ${superior.toUpperCase()} falhou. O sistema vai tentar de novo.` };
  }
}

/** Chave estável do andamento, para importar sem duplicar. */
export function movementKey(m: DatajudMovement): string {
  return `datajud:${m.code ?? "x"}:${m.at.toISOString()}:${m.name.toLowerCase()}`.slice(0, 200);
}

const variantOf = (complements: string[]) => complements.filter((c) => !GRAU_LABELS.includes(c)).sort().join("; ");
/** FNV-1a: sufixo curto e estável (este arquivo também vai para o navegador, sem `node:crypto`). */
const shortHash = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

/**
 * Separa os andamentos que ainda não estão no processo. O primeiro de cada código+horário+nome usa a chave antiga (não duplica
 * o que já foi importado); os demais, com complementos diferentes, ganham um sufixo.
 */
export function newDatajudMovements(movements: DatajudMovement[], existing: { externalKey: string | null; description: string | null }[]) {
  const known = new Map(existing.map((e) => [e.externalKey, e.description]));
  const groups = new Map<string, DatajudMovement[]>();
  for (const m of movements) groups.set(movementKey(m), [...(groups.get(movementKey(m)) ?? []), m]);
  const out: { movement: DatajudMovement; externalKey: string }[] = [];
  for (const [base, group] of groups) {
    const variant = (m: DatajudMovement) => m.variant ?? variantOf(m.complements);
    const suffixed = (m: DatajudMovement) => `${base.slice(0, 190)}#${shortHash(variant(m))}`;
    let pending = [...group].sort((a, b) => variant(a).localeCompare(variant(b))).filter((m) => !known.has(suffixed(m)));
    let baseTaken = known.has(base);
    if (baseTaken) {
      // qual deles é o que já está gravado na chave antiga?
      const stored = variantOf((known.get(base) ?? "").split("; ").filter(Boolean));
      const same = pending.find((m) => variant(m) === stored);
      // nenhum bate (o CNJ mudou o texto): um deles é o gravado, a não ser que todos os outros já tenham sufixo
      const drop = same ?? (pending.length === group.length ? pending[0] : undefined);
      pending = pending.filter((m) => m !== drop);
    }
    for (const m of pending) {
      out.push({ movement: m, externalKey: baseTaken ? suffixed(m) : base });
      baseTaken = true;
    }
  }
  return out;
}

/** Índice pequeno para o teste de conexão: o do TJSP é enorme e costuma estourar o tempo mesmo com tudo certo. */
export const DATAJUD_TEST_ALIAS = "tjrr";

/** Testa autenticação sem consultar dados de qualquer processo. Curto, porque há alguém esperando na tela. */
export async function testDatajudKey(key: string, opts: DatajudRequestOptions = { totalMs: 45_000, attemptMs: 30_000, delaysMs: [1_000] }): Promise<void> {
  await requestDatajud(DATAJUD_TEST_ALIAS, key, { size: 0, query: { match_none: {} } }, opts);
}
