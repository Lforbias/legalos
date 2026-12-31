import type { Page } from "playwright-core";
import type { EprocPortalTarget } from "./targets";

const CNJ_PATTERN = /\b\d{7}[-.\s]\d{2}[.\-\s]\d{4}[.\-\s]\d[.\-\s]\d{2}[.\-\s]\d{4}\b/g;
const digits = (value: string) => value.replace(/\D/g, "");
const formatCnj = (value: string) => {
  const number = digits(value);
  if (number.length !== 20) return null;
  return `${number.slice(0, 7)}-${number.slice(7, 9)}.${number.slice(9, 13)}.${number.slice(13, 14)}.${number.slice(14, 16)}.${number.slice(16)}`;
};

export type EprocPortfolioDiscovery = {
  numbers: string[];
  pagesRead: number;
  complete: boolean;
  message: string | null;
};

/** Reads only visible CNJ numbers from the authenticated eproc “Relação de Processos”. */
export async function discoverEprocPortfolio(
  page: Page,
  target: EprocPortalTarget,
  options: { maxPages?: number; onProgress?: (message: string) => Promise<void> | void } = {},
): Promise<EprocPortfolioDiscovery> {
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 100, 100));
  const expectedOrigin = new URL(target.loginUrl).origin;
  const currentOrigin = new URL(page.url()).origin;
  if (currentOrigin !== expectedOrigin) throw new Error("A sessão não está no endereço oficial do eproc selecionado.");

  await options.onProgress?.("Abrindo a Relação de Processos do eproc.");
  const quickSearch = page.locator("#txtNumProcessoPesquisaRapida, input[placeholder*='processo' i], input[aria-label*='processo' i]").first();
  if (!await quickSearch.isVisible({ timeout: 1_500 }).catch(() => false)) {
    throw new Error("O eproc não confirmou uma sessão autenticada no painel.");
  }
  const link = page.locator('a[href*="acao=relatorio_processo_procurador_listar"]').first();
  const href = await link.getAttribute("href").catch(() => null);
  if (!href) throw new Error("Não encontrei a opção “Relação de Processos” nesta conta do eproc.");
  const reportUrl = new URL(href, page.url());
  if (reportUrl.origin !== expectedOrigin || reportUrl.protocol !== "https:" || reportUrl.searchParams.get("acao") !== "relatorio_processo_procurador_listar") {
    throw new Error("O endereço da Relação de Processos não corresponde ao portal oficial selecionado.");
  }
  await page.goto(reportUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});

  const found = new Set<string>();
  const signatures = new Set<string>();
  let pagesRead = 0;
  let complete = false;
  let message: string | null = null;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const frames = page.frames();
    const texts = await Promise.all(frames.map((frame) => frame.locator("body").innerText({ timeout: 2_000 }).catch(() => "")));
    const perFrame = texts.map((text) => text.match(CNJ_PATTERN) ?? []);
    const activeFrameIndex = perFrame.reduce((best, rows, index) => rows.length > perFrame[best]!.length ? index : best, 0);
    const activeFrame = frames[activeFrameIndex] ?? page.mainFrame();
    const currentPageNumbers = perFrame.flat().map(digits).filter((number) => number.length === 20);
    const signature = [...new Set(currentPageNumbers)].sort().join(",");
    if (!signature) {
      message = "A página atual não apresentou números CNJ legíveis.";
      break;
    }
    if (signatures.has(signature)) {
      message = "A paginação repetiu os mesmos processos; a cobertura ficou parcial.";
      break;
    }
    signatures.add(signature);
    currentPageNumbers.forEach((number) => found.add(number));
    pagesRead += 1;
    await options.onProgress?.(`Relação do eproc: página ${pagesRead}; ${found.size} processos identificados.`);

    // O callback roda dentro do navegador. Sem funções nomeadas internas: o tsx/esbuild as embrulha com `__name`,
    // que não existe na página (era o erro "ReferenceError: __name is not defined").
    let nextControls: { index: number; text: string; next: boolean; disabled: boolean; visible: boolean }[];
    try {
      nextControls = await activeFrame.locator("a,button,[role='button'],input[type='submit'],input[type='button']").evaluateAll((elements) =>
        elements.map((element, index) => {
          const html = element as HTMLElement;
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const isVisible = style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
          const text = (html.innerText || (element as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
          const aria = element.getAttribute("aria-label") ?? "";
          const title = element.getAttribute("title") ?? "";
          const rel = element.getAttribute("rel") ?? "";
          const img = element.querySelector("img");
          const imgHint = `${img?.getAttribute("title") ?? ""} ${img?.getAttribute("alt") ?? ""}`;
          // link que abre outra ação do eproc não é paginação
          const href = element.getAttribute("href") ?? "";
          const elsewhere = Boolean(href) && !/^(#|javascript:)/i.test(href) && new URL(href, location.href).searchParams.get("acao") !== new URL(location.href).searchParams.get("acao");
          const classes = typeof html.className === "string" ? html.className : "";
          const container = element.closest(".dataTables_paginate,.pagination,[role='navigation'],nav,ul");
          const next = !elsewhere && (/(^|\s)next(\s|$)/i.test(classes) || /next/i.test(rel)
            || /pr[oó]xim|next|seguinte|avanç/i.test(`${aria} ${title}`) || /pr[oó]xima p[aá]gina|next page/i.test(imgHint)
            || Boolean(container && /^(pr[oó]xim[oa]?(\s+p[aá]gina)?|next(\s+page)?|seguinte|›|»|>+)$/i.test(text)));
          const disabled = element.matches("[disabled],[aria-disabled='true']") || /(^|\s)disabled(\s|$)/i.test(classes) || Boolean(element.closest(".disabled,[aria-disabled='true']"));
          return { index, text, next, disabled, visible: isVisible };
        }).filter((item) => item.next && item.visible));
    } catch {
      // Não perde o que já foi lido: importa como lista parcial.
      message = "Não consegui ler a paginação da relação; importei o que já tinha sido lido (lista parcial).";
      break;
    }

    if (!nextControls.length) {
      const infoText = (await activeFrame.locator(".dataTables_info,[class*='pagination' i],[role='navigation']").allInnerTexts().catch(() => [])).join(" ");
      const total = infoText.match(/(?:de|of)\s+(\d+)\s+(?:registros|resultados|entries|processos)/i);
      // O eproc também escreve o total no título da tabela: "Lista de Processos (37 registros)".
      const captions = (await activeFrame.locator("caption,.infraCaption").allInnerTexts().catch(() => [])).join(" ");
      const captionTotals = [...captions.matchAll(/\(\s*([\d.]+)\s+registros?/gi)].map((match) => Number(match[1]!.replaceAll(".", "")));
      const reported = captionTotals.length ? Math.max(...captionTotals) : total ? Number(total[1]) : null;
      if (reported !== null && found.size >= reported) complete = true;
      else message = reported !== null
        ? `O eproc informa ${reported} processo(s) e li ${found.size}; não achei como avançar de página.`
        : "Não consegui confirmar se todos os processos foram lidos: a tela não mostrou próxima página nem o total de registros.";
      break;
    }
    const next = nextControls[0]!;
    if (next.disabled) {
      complete = true;
      break;
    }
    const before = signature;
    await activeFrame.locator("a,button,[role='button'],input[type='submit'],input[type='button']").nth(next.index).click({ timeout: 5_000 }).catch(() => {
      throw new Error("O eproc não permitiu avançar para a próxima página da relação.");
    });
    let changed = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await page.waitForTimeout(250);
      const latest = await Promise.all(page.frames().map((frame) => frame.locator("body").innerText({ timeout: 1_000 }).catch(() => "")));
      const latestNumbers = latest.flatMap((text) => text.match(CNJ_PATTERN) ?? []).map(digits).filter((number) => number.length === 20);
      if ([...new Set(latestNumbers)].sort().join(",") !== before && latestNumbers.length) { changed = true; break; }
    }
    if (!changed) {
      message = "O eproc não carregou a próxima página da relação.";
      break;
    }
  }

  if (pagesRead === 0) throw new Error(message ?? "A relação do eproc não exibiu processos.");
  if (!complete && !message) message = "A leitura atingiu o limite de páginas; não confirmei a lista completa.";
  return { numbers: [...found].map((number) => formatCnj(number)!).filter(Boolean), pagesRead, complete, message };
}
