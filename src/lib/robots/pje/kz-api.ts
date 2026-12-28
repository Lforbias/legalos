import type { APIRequestContext, APIResponse, Page } from "playwright-core";
import { slowStepTimeoutMs } from "../proxy";

/**
 * Leitura do PJe da Justiça do Trabalho (PJe-JT 2.x, interface "pjekz") pela API interna que as próprias telas usam
 * (`/pje-comum-api/api/...`), com a sessão do login do robô (cookies do navegador isolado). Somente leitura (GET).
 *
 * Mapeado no TRT15 em 04/12/2026 (versão 2.22): painel do advogado (acervo = 1, arquivados = 5), dados do processo,
 * partes, linha do tempo (movimentos + documentos) e conteúdo dos documentos (PDF).
 *
 * Cuidado com ciência: documento de expediente ABERTO (intimação ainda não lida) nunca é baixado. Abrir o teor pode
 * contar como ciência da intimação; ele fica pendente até a pessoa tomar ciência pelo próprio PJe.
 */

export const KZ_PAINEL = { ACERVO: 1, EXPEDIENTES: 2, ARQUIVADOS: 5 } as const;
export type KzPainel = (typeof KZ_PAINEL)[keyof typeof KZ_PAINEL];

export type KzPainelRow = {
  id: number;
  numeroProcesso: string;
  classeJudicial?: string | null;
  descricaoOrgaoJulgador?: string | null;
  nomeParteAutora?: string | null;
  nomeParteRe?: string | null;
  dataAutuacao?: string | null;
  dataArquivamento?: string | null;
  segredoDeJustica?: boolean;
  /** Só no painel "Meus Expedientes" (intimações): lido da lista, sem abrir o documento (não registra ciência). */
  idProcessoParteExpediente?: number | null;
  dataCriacaoExpediente?: string | null;
  dataPrazoLegalParte?: string | null;
  dataCienciaParte?: string | null;
  prazoVencido?: boolean | null;
  pendenteResposta?: boolean | null;
};

export type KzProcesso = {
  id: number;
  numero: string;
  classeJudicial?: { descricao?: string | null; sigla?: string | null } | null;
  autuadoEm?: string | null;
  distribuidoEm?: string | null;
  valorDaCausa?: number | null;
  labelStatusProcesso?: string | null;
  segredoDeJustica?: boolean;
  justicaGratuita?: boolean;
  orgaoJulgador?: { descricao?: string | null } | null;
  localizacaoInicial?: { endereco?: { estado?: { sigla?: string | null } | null } | null } | null;
};

export type KzParte = { polo?: string | null; nome?: string | null; documento?: string | null; cpf?: string | null; tipo?: string | null; principal?: boolean };
export type KzPartes = Record<string, KzParte[] | undefined>;

export type KzTimelineItem = {
  id: number;
  titulo?: string | null;
  tipo?: string | null;
  data?: string | null;
  documento: boolean;
  documentoSigiloso?: boolean;
  ativo?: boolean;
  nomeSignatario?: string | null;
  codigoMovimentoCNJ?: string | number | null;
  infoExpedientes?: { expediente?: boolean; expedienteAberto?: boolean } | null;
};

export class KzApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const API = "/pje-comum-api/api";
export const KZ_TOKEN_REFRESH = "/pje-seguranca/api/token/refresh";

/** Cliente de leitura ligado ao contexto autenticado da página (mesmos cookies e proxy do login). */
/** Saída lenta (proxy): cada leitura espera o quanto for preciso, até o teto de `ROBOT_PJE_SLOW_STEP_MIN`. */
export type KzNetOptions = { slowNetwork?: boolean };

export function kzClient(page: Page, origin: string, opts: KzNetOptions = {}) {
  return kzClientFor(page.context().request, origin, opts);
}

/**
 * Cliente de leitura sobre qualquer contexto HTTP do Playwright: o do navegador logado ou um contexto só de rede
 * (`request.newContext`, sem Chromium) montado com a sessão guardada. O token de acesso do PJe dura 1 hora: no 401 o
 * cliente pede um novo em `/pje-seguranca/api/token/refresh` (como a própria tela faz) e repete uma vez.
 */
export function kzClientFor(request: APIRequestContext, origin: string, opts: KzNetOptions = {}) {
  const slowMs = opts.slowNetwork ? slowStepTimeoutMs() : 0;
  const url = (path: string) => `${origin}${path}`;
  const send = async (path: string, accept: string, timeout: number): Promise<APIResponse> => {
    let res = await request.get(url(path), { headers: { Accept: accept }, timeout, maxRedirects: 0 });
    if (res.status() === 401) {
      await res.dispose();
      const refreshed = await request.get(url(KZ_TOKEN_REFRESH), { headers: { Accept: "application/json" }, timeout: slowMs || 30_000, maxRedirects: 0 }).catch(() => null);
      await refreshed?.dispose();
      res = await request.get(url(path), { headers: { Accept: accept }, timeout, maxRedirects: 0 });
    }
    return res;
  };
  return {
    origin,
    async json<T>(path: string): Promise<T> {
      const res = await send(path, "application/json", slowMs || 45_000);
      if (res.status() === 401 || res.status() === 403) throw new KzApiError("O PJe encerrou a sessão do robô.", res.status());
      if (!res.ok()) throw new KzApiError(`O PJe respondeu HTTP ${res.status()}.`, res.status());
      const type = res.headers()["content-type"] ?? "";
      if (!type.includes("json")) throw new KzApiError("O PJe respondeu uma página em vez de dados (sessão expirada?).", res.status());
      return (await res.json()) as T;
    },
    /** Baixa um binário; recusa sem guardar se passar de `maxBytes`. */
    async binary(path: string, maxBytes: number): Promise<{ ok: true; bytes: Buffer; contentType: string } | { ok: false; reason: "TOO_LARGE" | "HTTP"; detail: string }> {
      const res = await send(path, "*/*", slowMs || 90_000);
      if (res.status() === 401 || res.status() === 403) throw new KzApiError("O PJe encerrou a sessão do robô.", res.status());
      if (!res.ok()) return { ok: false, reason: "HTTP", detail: `HTTP ${res.status()}` };
      const declared = Number(res.headers()["content-length"] ?? NaN);
      if (Number.isFinite(declared) && declared > maxBytes) { await res.dispose(); return { ok: false, reason: "TOO_LARGE", detail: `${declared} bytes` }; }
      const bytes = await res.body();
      if (bytes.length > maxBytes) return { ok: false, reason: "TOO_LARGE", detail: `${bytes.length} bytes` };
      return { ok: true, bytes, contentType: (res.headers()["content-type"] ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase() };
    },
  };
}
export type KzClient = ReturnType<typeof kzClientFor>;

/** Id do usuário no painel do advogado: a própria tela inicial chama `paineladvogado/{id}/totalizadores`. */
export async function kzPainelUserId(page: Page, origin: string, opts: KzNetOptions = {}): Promise<number> {
  const slowMs = opts.slowNetwork ? slowStepTimeoutMs() : 0;
  const re = /\/paineladvogado\/(\d+)\/totalizadores/;
  // A tela do painel é pesada (Angular): mesmo direto ela já passou de 45 s no TRT15; pelo proxy espera o que for preciso.
  const waiting = page.waitForResponse((r) => re.test(r.url()) && r.ok(), { timeout: slowMs || 120_000 });
  await page.goto(`${origin}/pjekz/painel/usuario-externo`, { waitUntil: slowMs ? "commit" : "domcontentloaded", timeout: slowMs || 90_000 });
  const res = await waiting;
  return Number(re.exec(res.url())![1]);
}

/** Lista completa de um painel (acervo ou arquivados), página a página. */
export async function kzListPainel(client: KzClient, userId: number, painel: KzPainel, maxPages = 50): Promise<{ rows: KzPainelRow[]; total: number; complete: boolean }> {
  const rows: KzPainelRow[] = [];
  let total = 0;
  for (let pagina = 1; pagina <= maxPages; pagina++) {
    const qs = new URLSearchParams({ pagina: String(pagina), tamanhoPagina: "100", tipoPainelAdvogado: String(painel), ordenacaoCrescente: "false", data: String(Date.now()), idPainelAdvogadoEnum: String(painel) });
    const page = await client.json<{ resultado?: KzPainelRow[]; totalRegistros?: number; qtdPaginas?: number }>(`${API}/paineladvogado/${userId}/processos?${qs}`);
    // Resposta sem a lista não é "painel vazio": o formato mudou ou veio um erro.
    if (!Array.isArray(page.resultado) && page.totalRegistros !== 0) throw new KzApiError("O PJe devolveu o painel num formato não reconhecido.", 200);
    total = page.totalRegistros ?? total;
    rows.push(...(page.resultado ?? []));
    if (!page.resultado?.length || pagina >= (page.qtdPaginas ?? 1)) return { rows, total, complete: rows.length >= total };
  }
  return { rows, total, complete: rows.length >= total };
}

export const kzProcesso = (c: KzClient, id: number) => c.json<KzProcesso>(`${API}/processos/id/${id}`);
export const kzPartes = (c: KzClient, id: number) => c.json<KzPartes>(`${API}/processos/id/${id}/partes`);
export const kzTimeline = (c: KzClient, id: number) =>
  c.json<KzTimelineItem[]>(`${API}/processos/id/${id}/timeline?somenteDocumentosAssinados=false&buscarMovimentos=true&buscarDocumentos=true`);
export const kzDocumentoPath = (processoId: number, documentoId: number) => `${API}/processos/id/${processoId}/documentos/id/${documentoId}/conteudo`;

/** Datas do PJe vêm sem fuso ("2026-11-24T11:14:31.152525"): são horário de Brasília (UTC−3, sem horário de verão). */
export function kzDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const v = value.trim();
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v : `${v.replace(/(\.\d{3})\d+$/, "$1")}${/T/.test(v) ? "" : "T00:00:00"}-03:00`;
  const d = new Date(withZone);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Atos do juízo que podem ser o teor de uma intimação (abrir sem saber a situação do expediente pode contar como ciência). */
const COMMUNICATION_DOC = /intima|notifica|\bcita[cç]|mandado|edital|expediente|despacho|decis[aã]o|senten[cç]a|ac[oó]rd[aã]o|ato ordinat|of[ií]cio/i;

/** Documento que o robô NÃO pode abrir: intimação em aberto (ciência), em dúvida sobre isso, ou sigiloso. */
export function kzDocumentBlock(item: KzTimelineItem): "EXPEDIENTE_ABERTO" | "EXPEDIENTE_INCERTO" | "SIGILOSO" | null {
  const info = item.infoExpedientes;
  if (info?.expedienteAberto) return "EXPEDIENTE_ABERTO";
  if (item.documentoSigiloso) return "SIGILOSO";
  if (info?.expediente && info.expedienteAberto !== false) return "EXPEDIENTE_INCERTO";
  const unknown = info?.expediente === undefined && info?.expedienteAberto === undefined;
  const name = `${item.tipo ?? ""} ${item.titulo ?? ""}`.trim();
  if (unknown && (!name || COMMUNICATION_DOC.test(name))) return "EXPEDIENTE_INCERTO";
  return null;
}

/** "TRT15" a partir de "trt15-1g". */
export function kzCourtCode(targetKey: string): string {
  return targetKey.split("-")[0]!.toUpperCase();
}

/** Destinos atendidos por esta leitura: os TRTs (PJe-JT). */
export function isKzTarget(targetKey: string): boolean {
  return /^trt\d{1,2}-[12]g$/.test(targetKey);
}
