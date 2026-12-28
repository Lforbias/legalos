/**
 * Consulta pública do e-SAJ (TJSP, 1º grau), só por HTTP e sem login.
 *
 * Lê o cabeçalho do processo e as movimentações, como qualquer pessoa vê no site.
 * Nunca abre documentos nem intimações: só faz GET em search.do, show.do e
 * carregarMovimentacoesAjax.do. Os links das movimentações (pasta digital,
 * validarAberturaIntimacaoNaoRecebida, receberIntimacao) são ignorados de propósito,
 * porque abrir uma intimação pelo portal pode registrar ciência.
 */
import { createHash } from "node:crypto";

export const ESAJ_BASE = "https://esaj.tjsp.jus.br";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export type EsajHttpResponse = { url: string; status: number; body: string };
/** Transporte trocável (testes injetam HTML fixo). Recebe a URL e devolve a resposta final, já seguindo redirecionamentos. */
export type EsajHttp = (url: string) => Promise<EsajHttpResponse>;

export class EsajError extends Error {
  constructor(message: string, readonly code: "NOT_FOUND" | "SECRET" | "BLOCKED" | "HTTP" | "PARSE", readonly retryable = false) {
    super(message);
  }
}

/** Cliente com cookies guardados entre as chamadas (o e-SAJ exige a mesma sessão para a busca e as movimentações). */
export function esajFetchHttp(opts: { timeoutMs?: number } = {}): EsajHttp {
  const jar = new Map<string, string>();
  return async (start) => {
    let url = start;
    for (let hop = 0; hop < 6; hop++) {
      if (!url.startsWith(`${ESAJ_BASE}/`)) throw new EsajError("O e-SAJ redirecionou para fora do site do tribunal.", "HTTP");
      const res = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
        headers: {
          "user-agent": UA,
          accept: "text/html,application/xhtml+xml,*/*;q=0.8",
          "accept-language": "pt-BR,pt;q=0.9",
          "x-requested-with": "XMLHttpRequest",
          ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        },
      });
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const kv = c.split(";")[0] ?? "";
        const i = kv.indexOf("=");
        if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = new URL(res.headers.get("location")!, url).href;
        continue;
      }
      return { url, status: res.status, body: await res.text() };
    }
    throw new EsajError("O e-SAJ redirecionou vezes demais.", "HTTP", true);
  };
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ordm: "º", ordf: "ª", sect: "§", deg: "°",
  aacute: "á", Aacute: "Á", agrave: "à", Agrave: "À", acirc: "â", Acirc: "Â", atilde: "ã", Atilde: "Ã",
  eacute: "é", Eacute: "É", ecirc: "ê", Ecirc: "Ê", iacute: "í", Iacute: "Í", oacute: "ó", Oacute: "Ó",
  ocirc: "ô", Ocirc: "Ô", otilde: "õ", Otilde: "Õ", uacute: "ú", Uacute: "Ú", uuml: "ü", Uuml: "Ü", ccedil: "ç", Ccedil: "Ç",
};

export function htmlText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] ?? m)
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

/** Partes do número CNJ usadas pela busca do e-SAJ. Só aceita processos da Justiça Estadual de SP (8.26). */
export function esajCnjParts(cnj: string): { numeroDigitoAno: string; foro: string; full: string } | null {
  const d = cnj.replace(/\D/g, "");
  if (d.length !== 20 || d.slice(13, 16) !== "826") return null;
  const numeroDigitoAno = `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}`;
  const foro = d.slice(16, 20);
  return { numeroDigitoAno, foro, full: `${numeroDigitoAno}.8.26.${foro}` };
}

export function esajSearchUrl(cnj: string): string {
  const p = esajCnjParts(cnj);
  if (!p) throw new EsajError("O número não é de um processo do TJSP.", "NOT_FOUND");
  const q = new URLSearchParams();
  q.set("conversationId", "");
  q.set("cbPesquisa", "NUMPROC");
  q.set("numeroDigitoAnoUnificado", p.numeroDigitoAno);
  q.set("foroNumeroUnificado", p.foro);
  q.append("dadosConsulta.valorConsultaNuUnificado", p.full);
  q.append("dadosConsulta.valorConsultaNuUnificado", "UNIFICADO");
  q.set("dadosConsulta.valorConsulta", "");
  q.set("dadosConsulta.tipoNuProcesso", "UNIFICADO");
  return `${ESAJ_BASE}/cpopg/search.do?${q.toString()}`;
}

export type EsajHeader = {
  codigo: string;
  number: string;
  className: string | null;
  subject: string | null;
  forum: string | null;
  courtUnit: string | null;
  judge: string | null;
  claimValue: string | null;
  distributedAt: Date | null;
  status: string | null;
};

const byId = (html: string, id: string): string | null => {
  const m = html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</(?:span|div|td)>`));
  const t = m ? htmlText(m[1]!) : "";
  return t ? t.slice(0, 300) : null;
};

function brDate(v: string | null): Date | null {
  const m = v?.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\D+(\d{2}):(\d{2}))?/);
  if (!m) return null;
  // horário de Brasília (UTC-3, sem horário de verão desde 2019)
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4] ?? "12"}:${m[5] ?? "00"}:00-03:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const NOT_FOUND_TEXT = /N(?:ã|&atilde;)o existem informa/i;
/** Marcas de uma página de consulta de verdade; nela, um script de reCAPTCHA é só parte do site, não um bloqueio. */
const KNOWN_PAGE = /codigoProcesso:|id="numeroProcesso"|containerMovimentacao|tabelaTodasMovimentacoes|CursorMovimentacoes|N(?:ã|&atilde;)o existem informa/i;

/** Lê a página show.do. Lança EsajError quando o processo não existe, está em segredo ou a página não é de processo. */
export function parseEsajShow(html: string, expectedCnj: string): EsajHeader {
  const codigo = html.match(/codigoProcesso:\s*'([^']*)'/)?.[1] ?? null;
  const queryCodigo = html.match(/queryString\s*=\s*'[^']*processo\.codigo=([A-Z0-9]+)/)?.[1] ?? null;
  if (codigo === "" && queryCodigo) throw new EsajError("Processo em segredo de justiça: a consulta pública pede a senha do processo.", "SECRET");
  if (!codigo) {
    if (NOT_FOUND_TEXT.test(html)) throw new EsajError("O e-SAJ não encontrou esse processo na consulta pública do 1º grau.", "NOT_FOUND");
    throw new EsajError("A página do e-SAJ não foi reconhecida (o site pode ter mudado ou estar em manutenção).", "PARSE", true);
  }
  const number = byId(html, "numeroProcesso")?.match(/\d{7}-\d{2}\.\d{4}\.8\.26\.\d{4}/)?.[0] ?? null;
  if (!number || number.replace(/\D/g, "") !== expectedCnj.replace(/\D/g, "")) {
    throw new EsajError("A página do e-SAJ não corresponde ao número consultado.", "PARSE");
  }
  return {
    codigo,
    number,
    className: byId(html, "classeProcesso"),
    subject: byId(html, "assuntoProcesso"),
    forum: byId(html, "foroProcesso"),
    courtUnit: byId(html, "varaProcesso"),
    judge: byId(html, "juizProcesso"),
    claimValue: byId(html, "valorAcaoProcesso")?.replace(/\s+/g, " ") ?? null,
    distributedAt: brDate(byId(html, "dataHoraDistribuicaoProcesso")),
    status: byId(html, "labelSituacaoProcesso"),
  };
}

export type EsajMovement = { externalId: string; date: Date | null; title: string; complement: string | null };

/**
 * Lê uma página de carregarMovimentacoesAjax.do (5 linhas, mais nova primeiro) e o cursor da próxima.
 * O id é o número da movimentação que o próprio e-SAJ põe no link (linkMovVincProc-N) quando existe;
 * senão, um resumo de data + título + complemento.
 */
export function parseEsajMovements(html: string): { movements: EsajMovement[]; nextCursor: string | null } {
  const movements: EsajMovement[] = [];
  const rows = html.split(/<tr\b(?=[^>]*\bcontainerMovimentacao\b)/).slice(1);
  for (const raw of rows) {
    const row = raw.split(/<\/tr>/)[0] ?? raw;
    const dateText = htmlText(row.match(/class="dataMovimentacao"[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "");
    const descHtml = row.match(/class="descricaoMovimentacao"[^>]*>([\s\S]*?)<\/td>/)?.[1] ?? "";
    const [titlePart, ...rest] = descHtml.split(/<br\s*\/?>/i);
    const title = htmlText(titlePart ?? "").replace(/\n/g, " ").slice(0, 1000);
    const complement = htmlText(rest.join("\n")).slice(0, 30000) || null;
    if (!title) continue;
    const date = brDate(dateText);
    const movId = row.match(/id="linkMovVincProc-(?:\d+-)?(\d+)"/)?.[1];
    const externalId = movId
      ? `mov:${movId}`
      : `h:${createHash("sha256").update(`${dateText}|${title}|${complement ?? ""}`).digest("hex").slice(0, 24)}`;
    movements.push({ externalId, date, title, complement });
  }
  const nextCursor = html.match(/id="cursorMovimentacoesPaginado"[^>]*value="([^"]+)"/)?.[1]
    ?? html.match(/value="([^"]+)"[^>]*id="cursorMovimentacoesPaginado"/)?.[1]
    ?? html.match(/id="trCursorMovimentacoes"[^>]*data-cursor="([^"]+)"/)?.[1]
    ?? html.match(/data-cursor="([^"]+)"[^>]*id="trCursorMovimentacoes"/)?.[1]
    ?? null;
  return { movements, nextCursor };
}

function assertPage(r: EsajHttpResponse) {
  if (r.status === 403 || r.status === 429) throw new EsajError(`O e-SAJ recusou o acesso agora (HTTP ${r.status}).`, "BLOCKED", true);
  if (r.status >= 500) throw new EsajError(`O e-SAJ está fora do ar (HTTP ${r.status}).`, "HTTP", true);
  if (r.status !== 200) throw new EsajError(`Resposta inesperada do e-SAJ (HTTP ${r.status}).`, "HTTP", true);
  if (/captcha/i.test(r.url) || (/g-recaptcha|hcaptcha/i.test(r.body) && !KNOWN_PAGE.test(r.body))) throw new EsajError("O e-SAJ pediu verificação humana; a leitura fica para depois.", "BLOCKED", true);
}

export type EsajReadResult = {
  header: EsajHeader;
  movements: EsajMovement[];
  /** true quando leu até o fim do histórico; false quando parou numa movimentação já conhecida ou no limite de páginas. */
  reachedEnd: boolean;
  stoppedAtKnown: boolean;
  pages: number;
};

/**
 * Busca o processo e lê as movimentações da mais nova para a mais antiga,
 * parando ao encontrar uma já conhecida (leitura incremental).
 */
export async function esajReadProcess(cnj: string, opts: {
  http: EsajHttp;
  known?: ReadonlySet<string>;
  maxPages?: number;
  pauseMs?: number;
}): Promise<EsajReadResult> {
  const pause = () => (opts.pauseMs ? new Promise((r) => setTimeout(r, opts.pauseMs)) : Promise.resolve());
  const show = await opts.http(esajSearchUrl(cnj));
  assertPage(show);
  const header = parseEsajShow(show.body, cnj);
  const maxPages = opts.maxPages ?? 40;
  const movements: EsajMovement[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  let stoppedAtKnown = false;
  let cutShort = false;
  do {
    await pause();
    const u = new URL(`${ESAJ_BASE}/cpopg/carregarMovimentacoesAjax.do`);
    u.searchParams.set("processo.codigo", header.codigo);
    if (cursor) u.searchParams.set("cursor", cursor);
    const page = await opts.http(u.href);
    assertPage(page);
    const parsed = parseEsajMovements(page.body);
    pages++;
    // Sem nenhuma linha reconhecida não dá para dizer que "não há novidade": é erro, nunca leitura em dia.
    if (!parsed.movements.length) {
      if (pages > 1 && !page.body.trim()) { cutShort = true; break; }
      throw new EsajError("A lista de movimentações do e-SAJ não foi reconhecida (o site pode ter mudado ou estar em manutenção).", "PARSE", true);
    }
    for (const m of parsed.movements) {
      if (opts.known?.has(m.externalId)) { stoppedAtKnown = true; break; }
      if (seen.has(m.externalId)) continue;
      seen.add(m.externalId);
      movements.push(m);
    }
    if (stoppedAtKnown) break;
    cursor = parsed.nextCursor && parsed.nextCursor !== cursor ? parsed.nextCursor : null;
  } while (cursor && pages < maxPages);
  return { header, movements, reachedEnd: !stoppedAtKnown && !cutShort && !cursor, stoppedAtKnown, pages };
}
