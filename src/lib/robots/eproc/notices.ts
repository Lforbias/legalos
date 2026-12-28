import type { Page } from "playwright-core";
import { pageSerializable } from "../pje/signature";
import { eprocAllowedOrigins, type EprocPortalTarget } from "./targets";

/**
 * Intimações do eproc: lê SOMENTE a lista "Citações/Intimações" do painel do advogado (tabela visível), sem clicar em
 * evento, documento ou botão de prazo — abrir a intimação é o que conta como ciência no eproc, e isso fica com o advogado.
 * O eproc é o mesmo sistema em todos os tribunais (origem TRF4); a leitura é defensiva: se a tabela não for reconhecida,
 * devolve `recognized: false` e nada é inventado.
 */
/** `extra`: demais células da linha (menos prazo/situação), para distinguir duas intimações com o mesmo evento e data. */
export type EprocNoticeRow = { processNumber: string; event: string | null; eventDate: string | null; deadline: string | null; extra?: string | null };
/** `seen`: linhas vistas na tabela (inclusive as puladas); `total`: o que a própria tabela diz ter. */
export type EprocNoticeList = { rows: EprocNoticeRow[]; truncated: boolean; recognized: boolean; seen?: number; total?: number | null };

/** Link da lista de citações/intimações emitido na sessão atual (mesmo host, origem oficial do destino). */
export function findEprocNoticesLink(): string | null {
  const LABEL = /cita[cç][õo]es\s*\/\s*intima[cç][õo]es/i;
  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    if (!link.getClientRects().length) continue;
    const text = (link.innerText || link.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    // a linha do painel às vezes tem o rótulo numa célula e o link (a contagem) na outra
    const rowText = (link.closest("tr")?.textContent ?? "").replace(/\s+/g, " ");
    if (!LABEL.test(text) && !LABEL.test(rowText)) continue;
    try {
      const url = new URL(link.href);
      if (url.protocol === "https:" && url.host === location.host && !url.username && !url.password) return url.href;
    } catch { /* link malformado */ }
  }
  return null;
}

/** Lê as linhas visíveis da tabela de intimações. Executa no navegador. */
export function collectEprocNotices(): EprocNoticeList {
  const rows: EprocNoticeRow[] = [];
  const limit = 300;
  let recognized = false;
  let seen = 0;
  let total: number | null = null;
  let lostRow = false;
  const cnjPattern = /\b\d{7}-\s*\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/;
  const normalize = (v: string) => v.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
  const content = (cell: HTMLTableCellElement | undefined, max: number) => (cell && cell.getClientRects().length ? cell.innerText.replace(/\s+/g, " ").trim().slice(0, max) || null : null);
  for (const table of Array.from(document.querySelectorAll("table"))) {
    if (!table.getClientRects().length) continue;
    const header = table.tHead?.rows[0] ?? table.rows[0];
    if (!header || Array.from(header.cells).some((c) => c.colSpan !== 1 || c.rowSpan !== 1)) continue;
    const cols = Array.from(header.cells).map((c) => normalize(c.innerText));
    const process = cols.findIndex((l) => /^(?:(?:n[º°o.]|numero) (?:do )?)?processo$/.test(l));
    if (process < 0) continue;
    const event = cols.findIndex((l) => /^(?:evento(?: de (?:intimacao|citacao))?|descricao(?: do evento)?|tipo|intimacao|citacao)$/.test(l));
    const date = cols.findIndex((l) => /^(?:data(?: do evento| de (?:intimacao|envio|expedicao|criacao))?|data\/hora|expedicao|enviada em)$/.test(l));
    const deadline = cols.findIndex((l) => /(?:prazo|data (?:final|limite|fim)|fim do prazo|vencimento)/.test(l));
    // sem coluna de evento nem de data não há como distinguir as intimações: melhor não registrar nada do que perder linhas
    if (event < 0 && date < 0) continue;
    recognized = true;
    // o total só vale se vier da própria tabela (legenda ou rodapé dela), não de outro quadro da tela
    const infos = [table.caption, table.closest(".dataTables_wrapper")?.querySelector<HTMLElement>(".dataTables_info"), table.id ? document.getElementById(`${table.id}_info`) : null];
    for (const info of infos) {
      const found = info?.getClientRects().length ? info.innerText.match(/(\d[\d.]*)\s+registros?\b|\bde\s+(\d[\d.]*)\s+(?:resultados|entries|intima[cç][õo]es|itens)/i) : null;
      if (found) { total = (total ?? 0) + Number((found[1] ?? found[2])!.replace(/\./g, "")); break; }
    }
    const others = cols.map((l, i) => (i === process || i === event || i === date || i === deadline || !l || /prazo|situacao|status|dias|acao|acoes|vencimento|final|limite/.test(l) ? -1 : i)).filter((i) => i >= 0);
    for (const body of Array.from(table.tBodies)) {
      for (const row of Array.from(body.rows)) {
        if (row === header || !row.getClientRects().length || row.cells.length < 2) continue;
        seen++;
        const processNumber = row.cells.length === cols.length ? content(row.cells[process], 80)?.match(cnjPattern)?.[0]?.replace(/\s+/g, "") : undefined;
        if (!processNumber) {
          // linha em formato inesperado que cita um processo é intimação não lida: a rodada fica parcial
          if (row.cells.length !== cols.length && cnjPattern.test(row.innerText)) lostRow = true;
          continue;
        }
        if (rows.length === limit) return { rows, truncated: true, recognized, seen, total };
        rows.push({ processNumber, event: event >= 0 ? content(row.cells[event], 400) : null, eventDate: date >= 0 ? content(row.cells[date], 40) : null, deadline: deadline >= 0 && deadline !== date ? content(row.cells[deadline], 60) : null, extra: others.map((i) => content(row.cells[i], 120)).filter(Boolean).join(" | ").slice(0, 400) || null });
      }
    }
  }
  return { rows, truncated: lostRow, recognized, seen, total };
}

/** Link do painel do advogado emitido na sessão atual (o robô chega aqui vindo da "Relação de Processos"). */
export function findEprocPanelLink(): string | null {
  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="acao=painel"]'))) {
    try {
      const url = new URL(link.href);
      if (url.protocol === "https:" && url.host === location.host && !url.username && !url.password) return url.href;
    } catch { /* link malformado */ }
  }
  return null;
}

/**
 * Paginação da lista (roda no navegador): o botão de próxima página fica marcado com `data-legalos-next`. Só aceita controle de paginação; nunca um link que abra outra ação do eproc (ciência).
 */
export function probeEprocNoticesPaging(): { next: boolean; unknownPager: boolean } {
  document.querySelectorAll("[data-legalos-next]").forEach((el) => el.removeAttribute("data-legalos-next"));
  const PAGER = ".dataTables_paginate, .pagination, [class*='paginac' i], [id*='Paginacao']";
  const action = new URL(location.href).searchParams.get("acao");
  let next = false;
  let lastPage = false;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("a, button, input[type='button'], input[type='submit'], [role='button']"))) {
    if (!el.getClientRects().length) continue;
    const img = el.querySelector("img");
    const hint = [el.getAttribute("aria-label"), el.getAttribute("title"), img?.getAttribute("title"), img?.getAttribute("alt")].join(" ");
    const text = (el.innerText || (el as HTMLInputElement).value || "").trim();
    const classes = el.getAttribute("class") ?? "";
    const isNext = /pr[oó]xima p[aá]gina|next page/i.test(hint) || /\bnext\b/i.test(el.getAttribute("rel") ?? "") || /(^|\s)next(\s|$)/i.test(classes)
      || Boolean(el.closest(PAGER) && /^(pr[oó]xim[oa]|seguinte|next|›|»|>)$/i.test(text));
    if (!isNext) continue;
    const href = el.getAttribute("href") ?? "";
    if (href && !/^(#|javascript:)/i.test(href) && new URL(href, location.href).searchParams.get("acao") !== action) continue;
    if (el.matches("[disabled], [aria-disabled='true']") || el.closest(".disabled, [aria-disabled='true']") || /(^|\s)disabled(\s|$)/i.test(classes)) {
      lastPage = true;
      continue;
    }
    el.setAttribute("data-legalos-next", "1");
    next = true;
    break;
  }
  const unknownPager = !next && !lastPage && Array.from(document.querySelectorAll<HTMLElement>(PAGER)).some((pager) =>
    Array.from(pager.querySelectorAll<HTMLElement>("a, button, option")).some((el) => (el.textContent ?? "").trim() === "2"));
  return { next, unknownPager };
}

const MAX_PAGES = 50;

/** Lê todas as páginas da lista já aberta. O que não der para confirmar volta como `truncated` (rodada parcial). */
async function readAllPages(tab: Page, allowed: string[]): Promise<EprocNoticeList> {
  const collect = pageSerializable(collectEprocNotices);
  let list = await tab.evaluate(collect);
  if (!list.recognized) return list;
  const rows = [...list.rows];
  let seen = list.seen ?? rows.length;
  let truncated = list.truncated;
  for (let pageNumber = 1; ; pageNumber++) {
    const paging = await tab.evaluate(pageSerializable(probeEprocNoticesPaging));
    const total = list.total ?? null;
    if (total !== null && seen >= total) break;
    if (!paging.next) {
      if (total !== null || paging.unknownPager) truncated = true;
      break;
    }
    if (pageNumber >= MAX_PAGES) { truncated = true; break; }
    const before = JSON.stringify(list.rows);
    const clicked = await tab.click("[data-legalos-next]", { timeout: 5_000 }).then(() => true, () => false);
    let changed: EprocNoticeList | null = null;
    for (let attempt = 0; clicked && !changed && attempt < 40; attempt++) {
      await tab.waitForTimeout(250);
      // durante a troca de página a leitura pode falhar; tenta de novo
      const current = await tab.evaluate(collect).catch(() => null);
      if (current?.recognized && current.rows.length && JSON.stringify(current.rows) !== before) changed = current;
    }
    if (!changed || !allowed.includes(new URL(tab.url()).origin)) { truncated = true; break; }
    list = changed;
    rows.push(...list.rows);
    seen += list.seen ?? list.rows.length;
    truncated ||= list.truncated;
  }
  return { rows, truncated, recognized: true };
}

/**
 * Volta ao painel numa aba à parte (a página do robô continua onde estava), abre a lista e lê todas as páginas.
 * `null` = lista não encontrada no painel.
 */
export async function readEprocNotices(page: Page, target: EprocPortalTarget): Promise<EprocNoticeList | null> {
  const allowed = eprocAllowedOrigins(target);
  if (!allowed.includes(new URL(page.url()).origin)) return null;
  const panelLink = await page.evaluate(pageSerializable(findEprocPanelLink));
  const tab = await page.context().newPage();
  const open = async (url: string) => {
    const response = await tab.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    return Boolean(response?.ok()) && allowed.includes(new URL(tab.url()).origin);
  };
  try {
    let href: string | null = null;
    for (const panel of [panelLink, target.loginUrl]) {
      if (!panel || !allowed.includes(new URL(panel).origin) || !(await open(panel))) continue;
      href = await tab.evaluate(pageSerializable(findEprocNoticesLink));
      if (href) break;
    }
    if (!href || !allowed.includes(new URL(href).origin) || !(await open(href))) return null;
    return await readAllPages(tab, allowed);
  } finally {
    await tab.close().catch(() => undefined);
  }
}
