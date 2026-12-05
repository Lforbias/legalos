import type { Page } from "playwright-core";
import { pageSerializable } from "../pje/signature";
import { eprocAllowedOrigins, type EprocPortalTarget } from "./targets";

/**
 * Intimações do eproc: lê SOMENTE a lista "Citações/Intimações" do painel do advogado (tabela visível), sem clicar em
 * evento, documento ou botão de prazo — abrir a intimação é o que conta como ciência no eproc, e isso fica com o advogado.
 * O eproc é o mesmo sistema em todos os tribunais (origem TRF4); a leitura é defensiva: se a tabela não for reconhecida,
 * devolve `recognized: false` e nada é inventado.
 */
export type EprocNoticeRow = { processNumber: string; event: string | null; eventDate: string | null; deadline: string | null };
export type EprocNoticeList = { rows: EprocNoticeRow[]; truncated: boolean; recognized: boolean };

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
  const normalize = (v: string) => v.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
  const content = (cell: HTMLTableCellElement | undefined, max: number) => (cell && cell.getClientRects().length ? cell.innerText.replace(/\s+/g, " ").trim().slice(0, max) || null : null);
  for (const table of Array.from(document.querySelectorAll("table"))) {
    if (!table.getClientRects().length) continue;
    const header = table.tHead?.rows[0] ?? table.rows[0];
    if (!header || Array.from(header.cells).some((c) => c.colSpan !== 1 || c.rowSpan !== 1)) continue;
    const cols = Array.from(header.cells).map((c) => normalize(c.innerText));
    const process = cols.findIndex((l) => /^(?:(?:n[º°o.]|numero) (?:do )?)?processo$/.test(l));
    if (process < 0) continue;
    recognized = true;
    const event = cols.findIndex((l) => /^(?:evento(?: de (?:intimacao|citacao))?|descricao(?: do evento)?|tipo|intimacao|citacao)$/.test(l));
    const date = cols.findIndex((l) => /^(?:data(?: do evento| de (?:intimacao|envio|expedicao|criacao))?|data\/hora|expedicao|enviada em)$/.test(l));
    const deadline = cols.findIndex((l) => /(?:prazo|data (?:final|limite|fim)|fim do prazo|vencimento)/.test(l));
    for (const body of Array.from(table.tBodies)) {
      for (const row of Array.from(body.rows)) {
        if (row === header || !row.getClientRects().length || row.cells.length !== cols.length) continue;
        const processNumber = content(row.cells[process], 80)?.match(/\b\d{7}-\s*\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/)?.[0]?.replace(/\s+/g, "");
        if (!processNumber) continue;
        if (rows.length === limit) return { rows, truncated: true, recognized };
        rows.push({ processNumber, event: event >= 0 ? content(row.cells[event], 400) : null, eventDate: date >= 0 ? content(row.cells[date], 40) : null, deadline: deadline >= 0 && deadline !== date ? content(row.cells[deadline], 60) : null });
      }
    }
  }
  return { rows, truncated: false, recognized };
}

/** Abre a lista numa aba à parte (o painel continua onde estava) e lê a tabela. `null` = lista não encontrada. */
export async function readEprocNotices(page: Page, target: EprocPortalTarget): Promise<EprocNoticeList | null> {
  const allowed = eprocAllowedOrigins(target);
  if (!allowed.includes(new URL(page.url()).origin)) return null;
  const href = await page.evaluate(pageSerializable(findEprocNoticesLink));
  if (!href || !allowed.includes(new URL(href).origin)) return null;
  const tab = await page.context().newPage();
  try {
    const response = await tab.goto(href, { waitUntil: "domcontentloaded", timeout: 20_000 });
    if (!response?.ok() || !allowed.includes(new URL(tab.url()).origin)) return null;
    return await tab.evaluate(pageSerializable(collectEprocNotices));
  } finally {
    await tab.close().catch(() => undefined);
  }
}
