import { chmod, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

// Não há limite de negócio para o tamanho do anexo. Este teto é só técnico: o arquivo passa inteiro pela memória e o robô
// tem 2000 MB (mem_limit); acima disso o processo seria derrubado e a fila inteira pararia.
const maxDocumentBytes = Number(process.env.BOX_LAB_MAX_DOCUMENT_BYTES) || 512 * 1024 * 1024;
const tooLargeError = () => Object.assign(new Error(`O documento excede o limite técnico de memória de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
// Um processo que está no eproc abre em segundos; 60 s ainda cobre o tribunal lento sem prender o lote por um que não está.
const processLookupTimeoutMs = Math.max(15_000, Number(process.env.EPROC_LOOKUP_TIMEOUT_MS ?? 60_000) || 60_000);
const sessionOpenTimeoutMs = 30_000;
// Transferência do arquivo (arquivo grande ou tribunal lento) e espera pela tela são prazos diferentes: um anexo que o
// eproc não entrega não pode prender a fila pelo prazo de um download grande.
const documentRequestTimeoutMs = Number(process.env.BOX_LAB_DOCUMENT_TIMEOUT_MS) || 180_000;
const documentCaptureTimeoutMs = 30_000;
// Depois disto a consulta não começa outro anexo; os que faltam vão para a próxima rodada.
const captureBudgetMs = 5 * 60_000;
const captureBudgetBytes = 200 * 1024 * 1024;
const documentCaptureBatchSize = Math.max(1, Math.min(20, Number(process.env.BOX_LAB_DOCUMENTS_PER_SYNC ?? 5) || 5));

const searchPatterns = {
  notFound: String.raw`processo\s+(n[ãa]o\s+(foi\s+)?encontrado|inexistente)|nenhum\s+(processo|registro)\s+(foi\s+)?encontrado|n[ãa]o\s+h[áa]\s+processos?|processo\s+n[ãa]o\s+localizado`,
  restricted: String.raw`sem\s+permiss[ãa]o|acesso\s+negado|segredo\s+de\s+justi[çc]a|sigilos`,
};

function digits(value) {
  return value.replace(/\D/g, '');
}

function displayCnj(value) {
  const valueDigits = digits(value);
  if (valueDigits.length !== 20) return value;
  return `${valueDigits.slice(0, 7)}-${valueDigits.slice(7, 9)}.${valueDigits.slice(9, 13)}.${valueDigits.slice(13, 14)}.${valueDigits.slice(14, 16)}.${valueDigits.slice(16)}`;
}

function hasPdfSignature(bytes) {
  return bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'));
}

const MIME_BY_EXTENSION = {
  pdf: 'application/pdf', html: 'text/html', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', tif: 'image/tiff', webp: 'image/webp',
  heic: 'image/heic', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', mov: 'video/quicktime',
  avi: 'video/x-msvideo', webm: 'video/webm', zip: 'application/zip', rtf: 'application/rtf', doc: 'application/msword', xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint', msg: 'application/vnd.ms-outlook',
};

const looksLikeHtml = (bytes) => /^[\uFEFF\s]*</.test(bytes.subarray(0, 512).toString('utf8'));

/** Formato pelo conteúdo do arquivo (o rótulo do eproc nem sempre diz). Devolve a extensão, ou null se não reconhecer. */
function sniffExtension(bytes, expectedType) {
  if (looksLikeHtml(bytes)) return null;
  if (hasPdfSignature(bytes)) return 'pdf';
  const hex = bytes.subarray(0, 4).toString('hex');
  const ascii = bytes.subarray(0, 16).toString('latin1');
  if (hex === '89504e47') return 'png';
  if (hex.startsWith('ffd8ff')) return 'jpg';
  if (ascii.startsWith('GIF8')) return 'gif';
  if (hex === '49492a00' || hex === '4d4d002a') return 'tif';
  if (ascii.startsWith('RIFF')) return { WEBP: 'webp', WAVE: 'wav', 'AVI ': 'avi' }[ascii.slice(8, 12)] ?? null;
  if (ascii.startsWith('OggS')) return 'ogg';
  if (ascii.startsWith('ID3') || /^ff(fb|f3|f2)/.test(hex)) return 'mp3';
  if (ascii.slice(4, 8) === 'ftyp') {
    const brand = ascii.slice(8, 12);
    return brand.startsWith('qt') ? 'mov' : brand.startsWith('M4A') ? 'm4a' : /^(hei|mif)/.test(brand) ? 'heic' : 'mp4';
  }
  if (hex === '1a45dfa3') return 'webm';
  if (hex === '504b0304') return ['docx', 'xlsx', 'pptx', 'odt'].includes(expectedType) ? expectedType : 'zip';
  if (hex === 'd0cf11e0') return ['xls', 'ppt', 'msg'].includes(expectedType) ? expectedType : 'doc';
  if (ascii.startsWith('{\\rtf')) return 'rtf';
  return null;
}

/** O eproc costuma devolver uma moldura com o arquivo dentro de um quadro. */
function wrappedDocumentUrl(bytes, baseUrl) {
  const match = bytes.subarray(0, 200_000).toString('utf8')
    .match(/<(?:iframe|frame|embed|object)\b[^>]*?\s(?:src|data)\s*=\s*["']([^"']*acao=acessar_documento_implementacao[^"']*)["']/i);
  return match ? new URL(match[1].replaceAll('&amp;', '&'), baseUrl) : null;
}

function summarizeNonPdfResponse(bytes) {
  const sample = bytes.subarray(0, 8192).toString('utf8');
  if (!/<!doctype\s+html|<html\b/i.test(sample)) return 'conteúdo não reconhecido';
  const title = sample.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    ?.replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const normalized = sample.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('pt-BR');
  const category = /captcha|não sou um robô|verificação humana/.test(normalized)
    ? 'verificação humana solicitada'
    : /sessão expirada|sessao expirada|faça login|faca login|autenticação necessária|autenticacao necessaria/.test(normalized)
      ? 'sessão/autenticação necessária'
      : /acesso negado|sem permissão|sem permiss[aã]o|não autorizado|nao autorizado/.test(normalized)
        ? 'acesso negado'
        : /documento.{0,30}(não encontrado|nao encontrado|indisponível|indisponivel)|arquivo.{0,30}(não encontrado|nao encontrado|indisponível|indisponivel)/.test(normalized)
          ? 'documento indisponível'
          : 'página HTML retornada pelo tribunal';
  return `${category}${title ? `; título=${JSON.stringify(title)}` : ''}`;
}

/**
 * HTML que é tela do sistema (login, sessão expirada, erro), e não a peça. As frases só valem em páginas curtas:
 * uma decisão pode falar em "acesso negado" sem ser tela de erro.
 */
export function isCourtSystemPage(bytes) {
  const sample = bytes.subarray(0, 200_000).toString('utf8');
  if (/<input\b[^>]*type\s*=\s*["']?password|id\s*=\s*["']frmLogin["']|class\s*=\s*["'][^"']*(g-recaptcha|h-captcha)/i.test(sample)) return true;
  const title = sample.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/[:\s]+/g, ' ').trim() ?? '';
  if (/^(eproc[ -]*)?(login|autentica[çc][ãa]o|erro\b|sess[ãa]o (expirada|encerrada)|acesso negado)/i.test(title)) return true;
  const text = sample.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length < 600 && /sess[ãa]o (expirada|expirou|encerrada|inv[áa]lida)|fa[çc]a (o )?login|acesso negado|sem permiss[ãa]o|link sem assinatura|n[ãa]o sou um rob[ôo]|erro (inesperado|interno)|indispon[íi]vel no momento/i.test(text);
}

function valueAfterLabel(text, label) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const normalizedLabel = label.toLocaleLowerCase('pt-BR').replace(/:$/, '');
  const index = lines.findIndex((line) => line.toLocaleLowerCase('pt-BR').replace(/:$/, '') === normalizedLabel);
  return index < 0 ? null : lines[index + 1] ?? null;
}

export class EprocBrowserSession {
  constructor({ tribunal, hostname, syncStates = new Map(), persist = async () => {}, saveDocument = async () => {}, isStored = null } = {}) {
    if (!['TJSP', 'TJMG', 'TRF2'].includes(tribunal) || !hostname) throw new TypeError('Informe tribunal e hostname oficial do eproc.');
    this.tribunal = tribunal;
    this.hostname = hostname;
    this.eprocHome = `https://${hostname}/eproc/`;
    const profileName = { TJSP: 'eproc-profile', TJMG: 'tjmg-eproc-profile', TRF2: 'trf2-eproc-profile' }[tribunal];
    const profileRoot = process.env.BOX_LAB_PROFILE_ROOT?.trim() || join(homedir(), '.legalos-box-lab');
    this.profileDirectory = join(profileRoot, profileName);
    this.label = `${tribunal}/eproc`;
    this.context = null;
    this.page = null;
    this.searchSelector = null;
    this.opening = null;
    this.syncStates = syncStates;
    this.persist = persist;
    this.saveDocument = saveDocument;
    this.isStored = isStored;
    this.diagnostics = { pageCount: 0, eprocPageCount: 0, searchBoxFound: false };
  }

  async status() {
    if (!this.context) return { state: 'closed', message: `A janela local do ${this.label} ainda não foi aberta.` };
    const authenticated = await this.isAuthenticated();
    return authenticated
      ? { state: 'authenticated', message: `Sessão local autenticada no ${this.label}.` }
      : this.diagnostics.eprocPageCount > 0
        ? { state: 'page_not_recognized', message: `O eproc abriu, mas o Box não reconheceu a caixa de pesquisa do advogado (${this.diagnostics.eprocPageCount} aba(s) do eproc verificadas). Atualize a janela do eproc e verifique novamente.`, diagnostics: this.diagnostics }
        : this.page && !this.page.isClosed()
          ? { state: 'page_not_recognized', message: 'A janela está aberta, mas não encontrei uma aba do eproc no perfil local do Box Lab. Confira a janela que foi aberta e verifique novamente.', diagnostics: this.diagnostics }
        : { state: 'login_required', message: `Faça login manualmente na janela local do ${this.label}.` };
  }

  async open() {
    if (this.opening) return this.opening;
    this.opening = this.openInternal();
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }

  async openInternal() {
    if (!this.context) {
      await mkdir(this.profileDirectory, { recursive: true, mode: 0o700 });
      await chmod(this.profileDirectory, 0o700);
      const options = { headless: false, args: ['--no-first-run', '--no-default-browser-check'] };
      if (process.env.BOX_LAB_CHROME_PATH) options.executablePath = process.env.BOX_LAB_CHROME_PATH;
      else options.channel = process.env.BOX_LAB_CHROME_CHANNEL ?? 'chrome';
      this.context = await chromium.launchPersistentContext(this.profileDirectory, options);
      this.page = this.context.pages()[0] ?? await this.context.newPage();
    }

    try {
      if (!this.page.url().startsWith(this.eprocHome)) await this.page.goto(this.eprocHome, { waitUntil: 'commit', timeout: sessionOpenTimeoutMs });
    } catch (error) {
      const detail = String(error?.message ?? error);
      const timedOut = /timeout|timed out|Timeout/i.test(detail);
      return {
        state: 'login_required',
        message: timedOut
          ? `A janela abriu, mas o ${this.label} não iniciou resposta em ${Math.round(sessionOpenTimeoutMs / 1000)} segundos. O acesso parou antes da tela de login; confira a conexão/VPN na janela e tente verificar novamente.`
          : `A janela abriu, mas não foi possível iniciar a página do ${this.label}. Confira a conexão/VPN na janela e tente novamente.`,
      };
    }
    return this.status();
  }

  async isAuthenticated() {
    if (!this.context) return false;
    const pages = this.context.pages().filter((page) => !page.isClosed());
    let eprocPageCount = 0;
    let searchBoxFound = false;
    const selectors = [
      '#txtNumProcessoPesquisaRapida',
      'input[placeholder*="processo" i]',
      'input[aria-label*="processo" i]',
    ];

    for (const page of pages) {
      let hostname;
      try {
        hostname = new URL(page.url()).hostname;
      } catch {
        continue;
      }
      if (hostname !== this.hostname) continue;
      eprocPageCount += 1;

      for (const selector of selectors) {
        try {
          if (await page.locator(selector).first().isVisible({ timeout: 350 })) {
            this.page = page;
            this.searchSelector = selector;
            this.diagnostics = { pageCount: pages.length, eprocPageCount, searchBoxFound: true };
            return true;
          }
          searchBoxFound = searchBoxFound || await page.locator(selector).count() > 0;
        } catch {
          // Continue through known search-box variants and open eproc tabs.
        }
      }
    }
    this.page = pages.find((page) => page.url().startsWith(this.eprocHome)) ?? pages.at(-1) ?? null;
    this.searchSelector = null;
    this.diagnostics = { pageCount: pages.length, eprocPageCount, searchBoxFound };
    return false;
  }

  async discoverProcessNumbers({ maxPages = 100 } = {}) {
    if (!this.context || !await this.isAuthenticated()) {
      return { status: 'awaiting_human', message: `Conclua o login manual na janela local do ${this.label} antes de descobrir a carteira.` };
    }
    let page = await this.context.newPage();
    const openedPages = [page];
    try {
      await page.goto(this.eprocHome, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(500);
      const quickSearch = page.locator('#txtNumProcessoPesquisaRapida, input[placeholder*="processo" i], input[aria-label*="processo" i]').first();
      if (!await quickSearch.isVisible({ timeout: 1_500 }).catch(() => false)) {
        return { status: 'awaiting_human', message: `A página inicial do ${this.label} não confirmou a sessão autenticada. Atualize a janela e tente novamente.` };
      }

      // The eproc navigation keeps this item inside a collapsed, often off-screen sidebar.
      // Read its authenticated href and navigate in the same browser context instead of clicking
      // a hidden menu element (which times out even though the route is present).
      const processListAction = page.locator('a[href*="acao=relatorio_processo_procurador_listar"]').first();
      const processListHref = await processListAction.getAttribute('href').catch(() => null);
      if (!processListHref) {
        return { status: 'unsupported_page', message: 'Não encontrei a opção “Relação de Processos” no painel do eproc. Abra o Painel do Advogado e confirme que essa opção está disponível para esta conta.' };
      }
      const processListUrl = new URL(processListHref, page.url());
      if (processListUrl.origin !== new URL(this.eprocHome).origin) {
        return { status: 'unsupported_page', message: 'O link da Relação de Processos saiu do domínio oficial esperado do eproc.' };
      }
      await page.goto(processListUrl.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(600);

      const found = new Set();
      const signatures = new Set();
      let pagesRead = 0;
      let paginationStopped = false;
      let paginationIssue = null;
      for (let index = 0; index < maxPages; index += 1) {
        const frameTexts = await Promise.all(page.frames().map((frame) => frame.locator('body').innerText({ timeout: 2_000 }).catch(() => '')));
        const frameMatches = frameTexts.map((content) => content.match(/\b\d{7}[-.\s]\d{2}[.\-\s]\d{4}[.\-\s]\d[.\-\s]\d{2}[.\-\s]\d{4}\b/g) ?? []);
        const activeFrameIndex = frameMatches.reduce((best, matches, current) => matches.length > frameMatches[best].length ? current : best, 0);
        const activeFrame = page.frames()[activeFrameIndex] ?? page.mainFrame();
        const pageNumbers = frameMatches.flat().map(digits).filter((number) => number.length === 20);
        const signature = [...new Set(pageNumbers)].sort().join(',');
        if (!signature) { paginationIssue = 'A página atual não apresentou números CNJ legíveis.'; break; }
        if (signatures.has(signature)) { paginationIssue = 'O controle de próxima página não avançou para novos processos.'; break; }
        signatures.add(signature);
        pageNumbers.forEach((number) => found.add(number));
        pagesRead += 1;

        const nextControl = await activeFrame.locator('a,button,[role="button"],input[type="submit"],input[type="button"]').evaluateAll((elements) => {
          const isVisible = (element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
          };
          return elements.map((element, elementIndex) => {
            const text = (element.innerText || element.value || '').replace(/\s+/g, ' ').trim();
            const aria = element.getAttribute('aria-label') || '';
            const title = element.getAttribute('title') || '';
            const rel = element.getAttribute('rel') || '';
            const classes = typeof element.className === 'string' ? element.className : '';
            const container = element.closest('.dataTables_paginate,.pagination,[role="navigation"],nav,ul');
            const isNext = /(^|\s)next(\s|$)/i.test(classes) || /next/i.test(rel) || /pr[oó]xim|next|seguinte|avanç/i.test(`${aria} ${title}`) || Boolean(container && /^(pr[oó]xim[oa]?(\s+p[aá]gina)?|next(\s+page)?|seguinte|›|»|>+)$/i.test(text));
            const disabled = element.matches('[disabled], [aria-disabled="true"]') || /(^|\s)disabled(\s|$)/i.test(classes) || Boolean(element.closest('.disabled,[aria-disabled="true"]'));
            return { elementIndex, text, isNext, disabled, visible: isVisible(element), html: element.outerHTML.slice(0, 240) };
          }).filter((item) => item.isNext && item.visible);
        });
        if (!nextControl.length) {
          // A paginated grid usually renders a disabled “next” control on the final page.
          // If no next control exists at all, do not assume a 50-row page is complete.
          const pageInfo = await activeFrame.locator('.dataTables_info,[class*="pagination" i],[role="navigation"]').allInnerTexts().catch(() => []);
          const infoText = pageInfo.join(' ');
          const totalMatch = infoText.match(/(?:de|of)\s+(\d+)\s+(?:registros|resultados|entries|processos)/i);
          // O eproc também escreve o total no título da tabela: "Lista de Processos (37 registros)".
          const captions = await activeFrame.locator('caption,.infraCaption').allInnerTexts().catch(() => []);
          const captionTotals = [...captions.join(' ').matchAll(/\(\s*([\d.]+)\s+registros?/gi)].map((match) => Number(match[1].replaceAll('.', '')));
          const reportedTotal = captionTotals.length ? Math.max(...captionTotals) : totalMatch ? Number(totalMatch[1]) : null;
          if (reportedTotal !== null && found.size >= reportedTotal) paginationStopped = true;
          else paginationIssue = 'Não reconheci o controle de próxima página nem uma indicação confiável do total de processos.';
          break;
        }
        if (nextControl[0].disabled) { paginationStopped = true; break; }
        const next = activeFrame.locator('a,button,[role="button"],input[type="submit"],input[type="button"]').nth(nextControl[0].elementIndex);
        try {
          await next.click({ timeout: 5_000 });
        } catch {
          paginationIssue = `Encontrei “${nextControl[0].text || nextControl[0].html}”, mas o controle não pôde ser acionado.`;
          break;
        }
        let pageChanged = false;
        for (let attempt = 0; attempt < 60; attempt += 1) {
          await page.waitForTimeout(250);
          const currentFrameTexts = await Promise.all(page.frames().map((frame) => frame.locator('body').innerText({ timeout: 1_000 }).catch(() => '')));
          const currentNumbers = currentFrameTexts.flatMap((content) => content.match(/\b\d{7}[-.\s]\d{2}[.\-\s]\d{4}[.\-\s]\d[.\-\s]\d{2}[.\-\s]\d{4}\b/g) ?? []).map(digits).filter((number) => number.length === 20);
          const currentSignature = [...new Set(currentNumbers)].sort().join(',');
          if (currentSignature && currentSignature !== signature) { pageChanged = true; break; }
        }
        if (!pageChanged) { paginationIssue = 'O eproc recebeu o avanço, mas manteve os mesmos processos após 15 segundos.'; break; }
      }
      if (pagesRead === 0) {
        return { status: 'unsupported_page', message: 'O eproc abriu a rota da Relação de Processos, mas não exibiu números CNJ. Confirme que a conta tem acesso à relação e tente novamente.' };
      }
      return {
        status: 'succeeded',
        processNumbers: [...found].map((number) => `${number.slice(0, 7)}-${number.slice(7, 9)}.${number.slice(9, 13)}.${number.slice(13, 14)}.${number.slice(14, 16)}.${number.slice(16)}`),
        pagesRead,
        completeListRead: paginationStopped,
        message: paginationStopped ? null : paginationIssue ?? 'A lista atingiu o limite de páginas; não confirmei que todos os processos foram lidos.',
      };
    } finally {
      await Promise.all(openedPages.map((openedPage) => openedPage.close().catch(() => {})));
    }
  }

  async lookup(processNumber, { onProgress } = {}) {
    if (!this.context) {
      return { status: 'awaiting_human', reason: 'EPROC_SESSION_NOT_OPEN', message: `Abra a janela local do ${this.label} e faça login antes de enviar a consulta.` };
    }
    if (!await this.isAuthenticated()) {
      const sessionStatus = await this.status();
      const pageNotRecognized = sessionStatus.state === 'page_not_recognized';
      return {
        status: 'awaiting_human',
        reason: pageNotRecognized ? 'EPROC_PAGE_NOT_RECOGNIZED' : 'EPROC_LOGIN_REQUIRED',
        message: pageNotRecognized
          ? sessionStatus.message
          : `Conclua manualmente o login no ${this.label} e reenvie o pedido.`,
      };
    }

    const expected = digits(processNumber);
    const search = this.page.locator(this.searchSelector ?? '#txtNumProcessoPesquisaRapida').first();
    let stage = 'localizar caixa de pesquisa';
    try {
      stage = 'preencher o número do processo';
      await search.fill(displayCnj(processNumber));
      stage = 'enviar a pesquisa ao eproc';
      // A tela de onde a pesquisa sai pode já ter "nenhum registro encontrado" num quadro qualquer: isso não conta.
      // A marca some quando o eproc carrega a página do resultado.
      await this.page.evaluate(({ notFound, restricted }) => {
        const text = (document.body?.innerText ?? '').slice(0, 20000);
        window.__legalosBeforeSearch = {
          notFound: (text.match(new RegExp(notFound, 'gi')) ?? []).length,
          restricted: (text.match(new RegExp(restricted, 'gi')) ?? []).length,
        };
      }, searchPatterns);
      await search.press('Enter');
      stage = 'aguardar o resultado do processo';
      // Termina assim que a capa do processo aparece OU o eproc avisa que não achou: um processo que não está neste
      // sistema (ex.: ainda no e-SAJ ou físico) não pode prender a sessão por 2 minutos.
      const outcome = await this.page.waitForFunction(
        ({ expectedDigits, notFound, restricted }) => {
          const cover = document.querySelector('#fldCapa');
          if (cover && cover.innerText.replace(/\D/g, '').includes(expectedDigits)) return 'found';
          const text = (document.body?.innerText ?? '').slice(0, 20000);
          const before = window.__legalosBeforeSearch;
          if ((text.match(new RegExp(notFound, 'gi')) ?? []).length > (before?.notFound ?? 0)) return 'not_found';
          if (!cover && (text.match(new RegExp(restricted, 'gi')) ?? []).length > (before?.restricted ?? 0)) return 'restricted';
          return false;
        },
        { expectedDigits: expected, ...searchPatterns },
        { timeout: processLookupTimeoutMs },
      ).then((handle) => handle.jsonValue());
      if (outcome === 'not_found') {
        return { status: 'not_found', reason: 'EPROC_PROCESS_NOT_FOUND', message: `O ${this.label} informou que o processo ${displayCnj(processNumber)} não foi encontrado neste sistema (pode estar no e-SAJ, ser físico ou de outro grau).` };
      }
      if (outcome === 'restricted') {
        return { status: 'restricted', reason: 'EPROC_PROCESS_RESTRICTED', message: `O ${this.label} não mostrou o processo ${displayCnj(processNumber)} para esta credencial (sigilo ou sem permissão).` };
      }

      stage = 'ler os eventos e anexos do processo';
      // A capa aparece antes do fim da página: sem esperar, processo grande era lido sem a tabela (ou pela metade).
      await this.page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {});
      await this.page.waitForSelector('#tblEventos tr td', { state: 'attached', timeout: 15_000 }).catch(() => {});
      const extracted = await this.page.evaluate((allowedHostname) => {
        const cover = document.querySelector('#fldCapa')?.innerText ?? '';
        const rows = [...(document.querySelectorAll('#tblEventos tr'))].map((row) => {
          const cells = [...row.querySelectorAll('td')];
          if (cells.length < 3) return null;
          const number = cells[0].innerText.trim().replace(/\D/g, '');
          const date = cells[1].innerText.trim();
          if (!/^\d+$/.test(number) || !/\d{2}\/\d{2}\/\d{4}/.test(date)) return null;
          const documents = [...row.querySelectorAll('a')].flatMap((anchor) => {
            try {
              const url = new URL(anchor.href, location.href);
              if (url.hostname !== allowedHostname || url.searchParams.get('acao') !== 'acessar_documento') return [];
              const remoteDocumentId = url.searchParams.get('doc');
              const remoteEventId = url.searchParams.get('evento');
              if (!remoteDocumentId) return [];
              const labelText = [anchor.innerText, anchor.getAttribute('aria-label'), anchor.title]
                .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
              const typeMatch = labelText.match(/\b(?:do tipo|tipo)\s+([a-z0-9]{2,5})\b/i);
              const nameMatch = labelText.match(/documento\s+(.+?)\s+do tipo/i);
              const extensionMatch = remoteDocumentId.match(/\.([a-z0-9]{2,5})$/i);
              const type = (typeMatch?.[1] ?? anchor.getAttribute('data-mimetype')?.match(/^[a-z0-9]{2,5}$/i)?.[0] ?? extensionMatch?.[1] ?? 'pdf')
                .toLowerCase().replace(/^htm$/, 'html').replace(/^jpeg$/, 'jpg').replace(/^tiff$/, 'tif');
              return [{
                remoteDocumentId,
                remoteEventId,
                href: url.href,
                label: nameMatch?.[1]?.trim() || labelText || 'Documento do evento',
                type,
              }];
            } catch {
              return [];
            }
          });
          return {
            number,
            date,
            description: cells[2].innerText.trim(),
            documents,
          };
        }).filter(Boolean);
        return { cover, rows, rowCount: document.querySelector('#tblEventos') ? document.querySelectorAll('#tblEventos tr').length : null };
      }, this.hostname);

      stage = 'validar o número retornado pelo eproc';
      // Do not infer the active process from a substring in the entire cover:
      // labels, parties and related-process numbers can contain other CNJs.
      // Read the canonical CNJ shown by eproc and compare all 20 digits.
      const displayedCnj = extracted.cover.match(/\b\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/)?.[0] ?? null;
      if (!displayedCnj || digits(displayedCnj) !== expected) {
        return { status: 'failed', reason: 'EPROC_RESULT_MISMATCH', message: 'O eproc exibiu um processo diferente do número solicitado.' };
      }

      const allEvents = extracted.rows;
      if (!allEvents.length) {
        return { status: 'failed', reason: 'EPROC_EVENTS_NOT_FOUND', message: `O processo abriu, mas a lista de eventos não foi reconhecida (${extracted.rowCount === null ? 'a tabela de eventos não apareceu na página' : `${extracted.rowCount} linha(s) sem número e data de evento`}).` };
      }
      const eventNumbers = [...new Set(allEvents.map((event) => Number(event.number)))].sort((a, b) => a - b);
      const highestEventNumber = eventNumbers.at(-1) ?? 0;
      const completeEventHistory = eventNumbers[0] === 1
        && eventNumbers.length === highestEventNumber
        && eventNumbers.every((number, index) => number === index + 1);
      const serializeUnstoredEvents = () => allEvents.map((event) => ({
        number: String(Number(event.number)),
        date: event.date,
        description: event.description,
        documents: event.documents.map((document) => ({
          label: document.label,
          type: document.type,
          status: 'not_synced',
        })),
      }));

      stage = 'comparar eventos novos e anexos';
      const processKey = this.tribunal === 'TJSP' ? expected : `${this.tribunal}:${expected}`;
      const now = new Date().toISOString();
      let syncState = this.syncStates.get(processKey);
      let mode = 'incremental';
      if (!syncState) {
        mode = 'baseline';
        syncState = {
          processNumber: displayCnj(displayedCnj),
          initializedAt: now,
          lastCheckedAt: now,
          baselineEventNumber: highestEventNumber,
          lastSeenEventNumber: completeEventHistory ? highestEventNumber : 0,
          historicalEventCursor: highestEventNumber,
          baselineSource: 'first_successful_lookup',
          events: {},
          documents: {},
        };
        this.syncStates.set(processKey, syncState);
        await this.persist();
      }

      const previousLastSeenEventNumber = syncState.lastSeenEventNumber ?? syncState.baselineEventNumber ?? 0;
      if (!Number.isInteger(syncState.historicalEventCursor)) {
        syncState.historicalEventCursor = syncState.baselineEventNumber ?? highestEventNumber;
      }
      const incremental = {
        mode,
        baselineEventNumber: syncState.baselineEventNumber,
        previousLastSeenEventNumber,
        lastSeenEventNumber: previousLastSeenEventNumber,
        currentEventCount: allEvents.length,
        completeEventHistory,
        historicalEventCursor: syncState.historicalEventCursor,
        historicalEventsScanned: 0,
        historicalDocumentsSaved: 0,
        historicalBackfillComplete: syncState.historicalEventCursor <= 0,
        newEvents: [],
        documentsUpdated: [],
        documentsSaved: [],
        pendingDocuments: [],
        message: '',
      };
      let returnedEvents = serializeUnstoredEvents();

      const newlyObserved = mode === 'baseline'
        ? []
        : allEvents.filter((event) => Number(event.number) > previousLastSeenEventNumber)
          .sort((a, b) => Number(a.number) - Number(b.number));

      const registerEvent = (event, discoveredAt = now) => {
        const eventNumber = String(Number(event.number));
        const eventRecord = {
          number: eventNumber,
          date: event.date,
          description: event.description,
          discoveredAt,
          documents: [],
        };
        for (const remoteDocument of event.documents) {
          const documentKey = createHash('sha256')
            .update(`${this.tribunal}|EPROC|${processKey}|${remoteDocument.remoteDocumentId}`)
            .digest('hex');
          eventRecord.documents.push(documentKey);
          const existingDocument = syncState.documents[documentKey];
          if (!existingDocument) {
            const extension = remoteDocument.type;
            syncState.documents[documentKey] = {
              documentKey,
              processNumber: displayCnj(processNumber),
              eventNumber,
              remoteDocumentId: remoteDocument.remoteDocumentId,
              label: remoteDocument.label,
              fileName: `${eventNumber}_${remoteDocument.label.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'documento'}.${extension}`,
              expectedType: remoteDocument.type,
              status: 'pending',
              attempts: 0,
              discoveredAt,
              historical: Number(eventNumber) <= previousLastSeenEventNumber,
              readOnly: true,
            };
          } else if (existingDocument.expectedType !== remoteDocument.type) {
            const previousType = existingDocument.expectedType;
            existingDocument.expectedType = remoteDocument.type;
            if (existingDocument.status !== 'saved' || previousType === 'html') {
              existingDocument.fileName = existingDocument.fileName.replace(/\.[a-z0-9]{1,5}$/i, `.${remoteDocument.type}`);
            }
            if (previousType === 'html' && remoteDocument.type === 'pdf'
              && ['saved', 'failed'].includes(existingDocument.status)) {
              existingDocument.status = 'pending';
              existingDocument.attempts = 0;
              existingDocument.lastAttemptAt = null;
              existingDocument.lastError = null;
              delete existingDocument.savedAt;
              delete existingDocument.sizeBytes;
              delete existingDocument.sha256;
              delete existingDocument.contentType;
              delete existingDocument.downloadPath;
            }
          }
        }
        syncState.events[eventNumber] = eventRecord;
        return eventRecord;
      };

      // Register every event and attachment before downloading. This makes
      // the returned JSON complete even when a document download fails.
      syncState.events ??= {};
      syncState.documents ??= {};
      const knownEvents = new Set(Object.keys(syncState.events));
      for (const event of allEvents) {
        registerEvent(event);
        if (!knownEvents.has(String(Number(event.number)))) incremental.historicalEventsScanned += 1;
      }
      syncState.historicalEventCursor = 0;
      incremental.historicalEventCursor = 0;
      incremental.historicalBackfillComplete = true;

      const currentDocumentLinks = new Map();
      for (const event of allEvents) {
        for (const remoteDocument of event.documents) {
          const documentKey = createHash('sha256')
            .update(`${this.tribunal}|EPROC|${processKey}|${remoteDocument.remoteDocumentId}`)
            .digest('hex');
          currentDocumentLinks.set(documentKey, remoteDocument);
        }
      }

      for (const document of Object.values(syncState.documents)) {
        // Recusados pelo limite de tamanho antigo voltam uma vez; "salvo" que o LegalOS não tem é baixado de novo.
        const oversized = document.status === 'skipped' && !document.requeuedAfterLimit && /limite/i.test(document.lastError ?? '');
        const lost = document.status === 'saved' && this.isStored && currentDocumentLinks.has(document.documentKey)
          && !await this.isStored(document.documentKey);
        if (!oversized && !lost) continue;
        if (oversized) document.requeuedAfterLimit = true;
        Object.assign(document, { status: 'pending', attempts: 0, lastAttemptAt: null, lastError: null });
      }

      const allPendingEntries = Object.values(syncState.documents)
        .filter((document) => document.status === 'pending' || document.status === 'failed')
        .sort((a, b) => Number(a.attempts ?? 0) - Number(b.attempts ?? 0)
          || Date.parse(a.lastAttemptAt ?? a.discoveredAt ?? 0) - Date.parse(b.lastAttemptAt ?? b.discoveredAt ?? 0)
          || Number(b.eventNumber) - Number(a.eventNumber));
      // Anexo que sumiu da lista não ocupa vaga do lote: senão a fila não anda.
      const listed = allPendingEntries.filter((document) => currentDocumentLinks.has(document.documentKey));
      const pendingEntries = listed.slice(0, documentCaptureBatchSize);
      for (const document of listed) delete document.unlisted;
      for (const document of allPendingEntries.filter((item) => !currentDocumentLinks.has(item.documentKey))) {
        document.unlisted = true; // a retomada automática de anexos não volta ao processo só por causa dele
        incremental.pendingDocuments.push({
          documentKey: document.documentKey,
          eventNumber: document.eventNumber,
          fileName: document.fileName,
          status: document.status,
          message: 'O anexo não apareceu na lista atual do eproc; será verificado de novo na próxima consulta.',
        });
      }
      const captureStartedAt = Date.now();
      let capturedBytes = 0;
      let completedDocumentAttempts = 0;
      const reportDocumentProgress = async (document) => {
        completedDocumentAttempts += 1;
        const message = `Processando anexos do eproc: lote ${completedDocumentAttempts}/${pendingEntries.length} de ${allPendingEntries.length} pendentes · evento #${document.eventNumber} · ${document.label}.`;
        try { await onProgress?.(message); } catch { /* Progress reporting must not interrupt document capture. */ }
      };
      for (const document of pendingEntries) {
        if (Date.now() - captureStartedAt > captureBudgetMs || capturedBytes > captureBudgetBytes) break;
        document.attempts += 1;
        document.lastAttemptAt = new Date().toISOString();
        const remoteDocument = currentDocumentLinks.get(document.documentKey);

        try {
          const fetched = await this.fetchEventDocument(remoteDocument.href, remoteDocument.type);
          const { bytes, contentType } = fetched;
          if (bytes.length > maxDocumentBytes) throw tooLargeError();
          if (!bytes.length) throw new Error('O eproc retornou um documento vazio.');
          capturedBytes += bytes.length;
          if (fetched.extension) document.fileName = document.fileName.replace(/\.[a-z0-9]{1,5}$/i, `.${fetched.extension}`);

          await this.saveDocument(document.documentKey, bytes);
          document.status = 'saved';
          document.savedAt = new Date().toISOString();
          document.sizeBytes = bytes.length;
          document.sha256 = createHash('sha256').update(bytes).digest('hex');
          document.contentType = contentType || MIME_BY_EXTENSION[remoteDocument.type] || 'application/octet-stream';
          document.downloadPath = `/api/v1/box/documents/${document.documentKey}`;
          document.lastError = null;
          incremental.documentsSaved.push({
            documentKey: document.documentKey,
            eventNumber: document.eventNumber,
            label: document.label,
            fileName: document.fileName,
            contentType: document.contentType,
            sizeBytes: document.sizeBytes,
            sha256: document.sha256,
            downloadPath: document.downloadPath,
            savedAt: document.savedAt,
          });
          if (document.historical) incremental.historicalDocumentsSaved += 1;
          incremental.documentsUpdated.push({
            eventNumber: document.eventNumber,
            label: document.label,
            fileName: document.fileName,
            status: document.status,
            historical: Boolean(document.historical),
            sizeBytes: document.sizeBytes,
            downloadPath: document.downloadPath,
            lastError: null,
          });
          await this.persist();
          await reportDocumentProgress(document);
        } catch (error) {
          document.status = error.permanent ? 'skipped' : 'failed';
          document.lastError = String(error?.message ?? error).slice(0, 1000);
          document.lastAttemptAt = new Date().toISOString();
          incremental.pendingDocuments.push({
            documentKey: document.documentKey,
            eventNumber: document.eventNumber,
            fileName: document.fileName,
            status: document.status,
            message: document.lastError,
          });
          incremental.documentsUpdated.push({
            eventNumber: document.eventNumber,
            label: document.label,
            fileName: document.fileName,
            status: document.status,
            historical: Boolean(document.historical),
            lastError: document.lastError,
          });
          await this.persist();
          await reportDocumentProgress(document);
        }
      }
      if (listed.length > completedDocumentAttempts) {
        incremental.pendingDocuments.push({
          status: 'pending',
          message: `${listed.length - completedDocumentAttempts} anexo(s) aguardam os próximos lotes de captura.`,
        });
      }

      incremental.newEvents = newlyObserved.map((event) => ({
        number: String(Number(event.number)),
        date: event.date,
        description: event.description,
        documents: (syncState.events[String(Number(event.number))]?.documents ?? []).map((documentKey) => {
          const doc = syncState.documents[documentKey];
          return {
            documentKey,
            label: doc.label,
            fileName: doc.fileName,
            status: doc.status,
            contentType: doc.contentType ?? null,
            sizeBytes: doc.sizeBytes ?? null,
            sha256: doc.sha256 ?? null,
            downloadPath: doc.downloadPath ?? null,
            lastError: doc.lastError ?? null,
          };
        }),
      }));

      returnedEvents = allEvents.map((event) => ({
        number: String(Number(event.number)),
        date: event.date,
        description: event.description,
        documents: event.documents.map((remoteDocument) => {
          const documentKey = createHash('sha256')
            .update(`${this.tribunal}|EPROC|${processKey}|${remoteDocument.remoteDocumentId}`)
            .digest('hex');
          const document = syncState.documents[documentKey];
          return {
            documentKey,
            label: remoteDocument.label,
            type: remoteDocument.type,
            fileName: document?.fileName ?? null,
            status: document?.status ?? 'pending',
            contentType: document?.contentType ?? null,
            sizeBytes: document?.sizeBytes ?? null,
            sha256: document?.sha256 ?? null,
            downloadPath: document?.downloadPath ?? null,
            lastError: document?.lastError ?? null,
          };
        }),
      }));

      const pendingTotal = Object.values(syncState.documents).filter((document) => document.status === 'pending' || document.status === 'failed').length;
      // Histórico incompleto: os eventos e anexos que apareceram entram, mas o ponto de sincronização não avança.
      if (completeEventHistory) syncState.lastSeenEventNumber = Math.max(previousLastSeenEventNumber, highestEventNumber);
      syncState.lastHistoryComplete = completeEventHistory;
      syncState.lastCheckedAt = new Date().toISOString();
      syncState.lastSuccessfulRequestAt = syncState.lastCheckedAt;
      syncState.currentEventCount = allEvents.length;
      syncState.pendingDocumentCount = pendingTotal;
      incremental.lastSeenEventNumber = syncState.lastSeenEventNumber;
      const historicalPending = Object.values(syncState.documents).filter((document) => document.historical && (document.status === 'pending' || document.status === 'failed')).length;
      const backfillProgress = incremental.historicalBackfillComplete
        ? 'A varredura dos eventos históricos terminou.'
        : `A retrocarga continua pelos eventos anteriores a ${syncState.historicalEventCursor + 1}.`;
      const documentBatchSummary = allPendingEntries.length
        ? `Lote de anexos tentado: ${completedDocumentAttempts}/${allPendingEntries.length}.`
        : '';
      if (mode === 'baseline') {
        incremental.message = `Histórico completo: ${allEvents.length} evento(s); ${incremental.documentsSaved.length} documento(s) salvo(s) nesta consulta; ${pendingTotal} anexo(s) pendente(s). ${documentBatchSummary} ${backfillProgress}`;
      } else if (newlyObserved.length) {
        incremental.message = `${newlyObserved.length} evento(s) novo(s); ${incremental.documentsSaved.length} documento(s) salvo(s) nesta consulta, incluindo ${incremental.historicalDocumentsSaved} histórico(s); ${pendingTotal} anexo(s) pendente(s) no total. ${documentBatchSummary} ${backfillProgress}`;
      } else if (incremental.historicalDocumentsSaved) {
        incremental.message = `${incremental.historicalDocumentsSaved} documento(s) histórico(s) salvo(s); ${historicalPending} histórico(s) pendente(s). ${documentBatchSummary} ${backfillProgress}`;
      } else if (pendingTotal) {
        incremental.message = `Nenhum evento novo; ${allEvents.length} evento(s) no histórico e ${incremental.documentsSaved.length} documento(s) salvo(s) nesta consulta. ${pendingTotal} anexo(s) pendente(s). ${documentBatchSummary} ${backfillProgress}`;
      } else if (!incremental.historicalBackfillComplete) {
        incremental.message = `Nenhum evento novo. ${backfillProgress}`;
      } else {
        incremental.message = `Nenhum evento novo desde o evento ${syncState.lastSeenEventNumber}.`;
      }
      if (!completeEventHistory) incremental.message = `A lista de eventos parece incompleta: ${allEvents.length} evento(s) lidos; o ponto de sincronização não foi avançado. ${documentBatchSummary}`.trim();
      await this.persist();

      return {
        status: 'succeeded',
        message: incremental.message || `Consulta de leitura concluída no ${this.label}.`,
        data: {
          source: `${this.tribunal} eproc`,
          processNumber: displayCnj(processNumber),
          class: valueAfterLabel(extracted.cover, 'Classe da ação'),
          competence: valueAfterLabel(extracted.cover, 'Competência'),
          filedAt: valueAfterLabel(extracted.cover, 'Data de autuação'),
          caseStatus: valueAfterLabel(extracted.cover, 'Situação'),
          courtUnit: valueAfterLabel(extracted.cover, 'Órgão Julgador'),
          eventCount: allEvents.length,
          eventNumberCeiling: highestEventNumber,
          documentCount: allEvents.reduce((total, event) => total + event.documents.length, 0),
          completeEventHistory,
          events: returnedEvents,
          incremental,
          retrievedAt: now,
          readOnly: true,
        },
      };
    } catch (error) {
      const pageText = await this.page.locator('body').innerText().catch(() => '');
      if (/captcha|verifique que você é humano|não sou um robô/i.test(pageText)) {
        return { status: 'awaiting_human', reason: 'EPROC_HUMAN_CHECK', message: 'O eproc solicitou uma verificação humana. Conclua-a na janela aberta e envie novamente.' };
      }
      const browserError = String(error?.message ?? error).split('\n')[0].slice(0, 220);
      return { status: 'failed', reason: 'EPROC_LOOKUP_FAILED', message: `Falha ao ${stage}. ${browserError || 'Confira a janela do navegador.'}` };
    }
  }

  async fetchEventDocument(href, expectedType) {
    const target = new URL(href);
    if (target.hostname !== this.hostname || target.searchParams.get('acao') !== 'acessar_documento') {
      throw new Error('O link do documento não pertence ao endpoint esperado do eproc.');
    }

    const referer = this.page?.url()?.startsWith(this.eprocHome) ? this.page.url() : this.eprocHome;
    const request = async (url, from) => {
      const response = await this.context.request.get(url, { timeout: documentRequestTimeoutMs, headers: { Referer: from } });
      if (!response.ok()) throw new Error(`O eproc respondeu HTTP ${response.status()} ao abrir o documento.`);
      const headers = response.headers();
      if (Number(headers['content-length'] ?? 0) > maxDocumentBytes) throw tooLargeError();
      const bytes = await response.body();
      if (bytes.length > maxDocumentBytes) throw tooLargeError();
      const contentType = (headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
      return { bytes, contentType, url: response.url(), onHost: new URL(response.url()).hostname === this.hostname };
    };
    const asFile = ({ bytes, contentType, onHost }) => {
      if (!onHost) return null;
      const extension = sniffExtension(bytes, expectedType);
      if (extension) return { bytes, contentType: MIME_BY_EXTENSION[extension], extension };
      // Formato sem assinatura conhecida: vale quando o eproc anunciou o anexo como outra coisa e não veio uma página.
      return !['pdf', 'html'].includes(expectedType) && !looksLikeHtml(bytes) && !contentType.includes('html')
        ? { bytes, contentType }
        : null;
    };

    const direct = await request(target.href, referer);
    let current = direct;
    for (let depth = 0; depth < 3; depth += 1) {
      const file = asFile(current);
      if (file) return file;
      const next = current.onHost ? wrappedDocumentUrl(current.bytes, current.url) : null;
      if (!next || next.hostname !== this.hostname) break;
      try {
        current = await request(next.href, current.url);
      } catch (error) {
        if (error.permanent) throw error;
        current = direct;
        break;
      }
    }

    if (expectedType === 'pdf') return this.fetchPdfByProcessLink(target, referer, direct.contentType, direct.bytes);
    if (expectedType !== 'html' || !current.onHost || !looksLikeHtml(current.bytes) || isCourtSystemPage(current.bytes)) {
      throw new Error(`O eproc devolveu uma tela de login ou de erro no lugar do documento (${summarizeNonPdfResponse(current.bytes)}).`);
    }
    return { bytes: current.bytes, contentType: current.contentType, extension: 'html' };
  }

  async fetchPdfByProcessLink(target, referer, directContentType, directBytes) {
    const expectedDocumentId = target.searchParams.get('doc');
    const deadline = Date.now() + documentCaptureTimeoutMs;
    const transferDeadline = Date.now() + documentRequestTimeoutMs;
    const expired = () => new Error(`Tempo limite de ${documentCaptureTimeoutMs / 1000} segundos para capturar o documento atingido.`);
    const remainingMs = () => Math.max(0, deadline - Date.now());
    const transferMs = () => Math.max(1, transferDeadline - Date.now());
    const withinDeadline = (maxMs) => {
      const remaining = remainingMs();
      if (remaining <= 0) throw expired();
      return Math.min(maxMs, remaining);
    };
    const withRemainingTime = async (promise) => {
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(expired()), transferMs());
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    // Downloads em andamento: enquanto houver um, a espera vai até o prazo de transferência.
    let transfers = 0;
    const page = await this.context.newPage();
    const monitoredPages = new Set();
    const openedPages = [];
    const responseNotes = [];
    let observingDocument = false;
    let resolveDocument;
    let rejectDocument;
    const documentPromise = new Promise((resolve, reject) => {
      resolveDocument = resolve;
      rejectDocument = reject;
    });

    const monitorPage = (candidatePage) => {
      if (monitoredPages.has(candidatePage)) return;
      monitoredPages.add(candidatePage);
      candidatePage.on('response', (response) => {
        void (async () => {
          const responseUrl = new URL(response.url());
          if (responseUrl.hostname !== this.hostname) return;
          const headers = response.headers();
          const contentType = (headers['content-type'] ?? '').toLowerCase();
          const disposition = (headers['content-disposition'] ?? '').toLowerCase();
          const looksLikePdf = contentType.includes('application/pdf')
            || disposition.includes('.pdf')
            || /\.pdf(?:$|[?#])/i.test(responseUrl.href);
          const relatedToDocument = observingDocument && responseUrl.pathname.endsWith('/controlador.php');

          if (relatedToDocument && responseNotes.length < 8) {
            const action = responseUrl.searchParams.get('acao') ?? 'sem-acao';
            responseNotes.push(`${response.status()} ${contentType || 'sem content-type'} acao=${action}`.slice(0, 120));
          }
          if (!looksLikePdf || !response.ok()) return;
          if (Number(headers['content-length'] ?? 0) > maxDocumentBytes) {
            rejectDocument(tooLargeError());
            return;
          }
          transfers += 1;
          const bytes = await response.body().finally(() => { transfers -= 1; });
          if (bytes.length > maxDocumentBytes) {
            rejectDocument(tooLargeError());
            return;
          }
          if (hasPdfSignature(bytes)) resolveDocument({ bytes, contentType: 'application/pdf' });
          else if (responseNotes.length < 8) {
            responseNotes.push(`Resposta identificada como PDF sem assinatura; ${bytes.length} bytes; ${summarizeNonPdfResponse(bytes)}.`);
          }
        })().catch((error) => {
          if (error.permanent) rejectDocument(error);
          else if (responseNotes.length < 8) responseNotes.push(String(error?.message ?? error).slice(0, 160));
        });
      });
      candidatePage.on('download', (download) => {
        transfers += 1;
        void (async () => {
          const failure = await download.failure();
          if (failure) throw new Error(`O navegador não concluiu o download: ${failure}.`);
          const stream = await download.createReadStream();
          if (!stream) throw new Error('O navegador não disponibilizou o arquivo baixado.');
          const chunks = [];
          let total = 0;
          for await (const chunk of stream) {
            total += chunk.length;
            if (total > maxDocumentBytes) {
              stream.destroy();
              throw tooLargeError();
            }
            chunks.push(chunk);
          }
          const bytes = Buffer.concat(chunks);
          await download.delete?.().catch(() => {});
          if (!hasPdfSignature(bytes)) throw new Error('O arquivo baixado pelo navegador não contém um PDF válido.');
          resolveDocument({ bytes, contentType: 'application/pdf' });
        })().catch((error) => {
          if (error.permanent) rejectDocument(error);
          else if (responseNotes.length < 8) responseNotes.push(String(error?.message ?? error).slice(0, 160));
        }).finally(() => { transfers -= 1; });
      });
    };

    const onContextPage = (newPage) => {
      openedPages.push(newPage);
      monitorPage(newPage);
    };

    try {
      await page.setExtraHTTPHeaders({ Referer: referer });
      monitorPage(page);
      this.context.on('page', onContextPage);
      await page.goto(referer, { waitUntil: 'domcontentloaded', timeout: withinDeadline(documentRequestTimeoutMs) });

      const links = page.locator('#tblEventos a');
      const linkIndex = await links.evaluateAll((anchors, { documentId, allowedHostname }) => anchors.findIndex((anchor) => {
        try {
          const url = new URL(anchor.href);
          return url.hostname === allowedHostname
            && url.searchParams.get('acao') === 'acessar_documento'
            && url.searchParams.get('doc') === documentId;
        } catch {
          return false;
        }
      }), { documentId: expectedDocumentId, allowedHostname: this.hostname });
      if (linkIndex < 0) throw new Error('Não encontrei o link do documento ao reabrir a página do processo.');

      const link = links.nth(linkIndex);
      observingDocument = true;
      const popupPromise = page.waitForEvent('popup', { timeout: withinDeadline(5000) }).catch(() => null);
      await link.click({ timeout: withinDeadline(5000) });
      const popup = await popupPromise;

      if (popup) {
        await popup.waitForLoadState('domcontentloaded', { timeout: withinDeadline(3000) }).catch(() => {});
        // Chrome renders inline PDFs in its built-in extension viewer. In that
        // path the PDF bytes are not exposed as the frame's response body; use
        // the viewer's own Download control and capture Playwright's download.
        let pdfViewerFrame = null;
        for (let attempt = 0; attempt < 6 && !pdfViewerFrame; attempt += 1) {
          pdfViewerFrame = popup.frames().find((frame) => {
            try {
              const frameUrl = new URL(frame.url());
              return frameUrl.protocol === 'chrome-extension:' && /pdf/i.test(frameUrl.pathname);
            } catch {
              return false;
            }
          }) ?? null;
          if (!pdfViewerFrame) await popup.waitForTimeout(Math.min(250, withinDeadline(250))).catch(() => {});
        }
        if (pdfViewerFrame) {
          try {
            const downloadButton = pdfViewerFrame.getByRole('button', { name: /download/i }).first();
            await downloadButton.waitFor({ state: 'visible', timeout: withinDeadline(2500) });
            await downloadButton.click({ timeout: withinDeadline(2500) });
            responseNotes.push('visualizador PDF do Chrome acionou o download do documento');
          } catch (error) {
            if (error.permanent) throw error;
            responseNotes.push(`não consegui acionar o download do visualizador PDF: ${String(error?.message ?? error).slice(0, 120)}`);
          }
        }
        const implementationFrame = popup.frames().find((frame) => {
          try {
            const frameUrl = new URL(frame.url());
            return frameUrl.hostname === target.hostname
              && frameUrl.searchParams.get('acao') === 'acessar_documento_implementacao';
          } catch {
            return false;
          }
        });

        if (implementationFrame) {
          const candidates = [implementationFrame.url()];
          const visited = new Set();
          for (let index = 0; index < 4 && candidates.length; index += 1) {
            const candidateUrl = candidates.shift();
            if (visited.has(candidateUrl)) continue;
            visited.add(candidateUrl);
            try {
              const parsedCandidate = new URL(candidateUrl);
              if (parsedCandidate.hostname !== target.hostname) continue;
              const candidateResponse = await this.context.request.get(candidateUrl, {
                timeout: transferMs(),
                headers: { Referer: target.href },
              });
              const finalResponseUrl = new URL(candidateResponse.url());
              if (finalResponseUrl.hostname !== target.hostname) {
                responseNotes.push(`redirecionamento fora do domínio ${this.tribunal} recusado (${finalResponseUrl.hostname})`);
                continue;
              }
              const contentType = (candidateResponse.headers()['content-type'] ?? '').toLowerCase();
              responseNotes.push(`${candidateResponse.status()} ${contentType || 'sem content-type'} acao=${parsedCandidate.searchParams.get('acao') ?? 'sem-acao'} (quadro)`);
              if (!candidateResponse.ok()) continue;
              const bytes = await candidateResponse.body();
              if (bytes.length > maxDocumentBytes) {
                throw tooLargeError();
              }
              if (hasPdfSignature(bytes)) return { bytes, contentType: 'application/pdf' };

              const browserFetch = await withRemainingTime(popup.evaluate(async ({ url, maxBytes }) => {
                try {
                  const response = await fetch(url, { credentials: 'include' });
                  const bytes = new Uint8Array(await response.arrayBuffer());
                  const prefix = String.fromCharCode(...bytes.subarray(0, 1024));
                  const hasPdfHeader = prefix.includes('%PDF-');
                  const result = {
                    ok: response.ok,
                    status: response.status,
                    contentType: response.headers.get('content-type') ?? '',
                    sizeBytes: bytes.length,
                    prefixHex: [...bytes.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
                    hasPdfHeader,
                  };
                  if (!response.ok || !hasPdfHeader || bytes.length > maxBytes) return result;
                  let base64 = '';
                  const chunkSize = 0x7ffe;
                  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                    base64 += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
                  }
                  return { ...result, base64 };
                } catch (error) {
                  return { error: String(error?.message ?? error).slice(0, 180) };
                }
              }, { url: candidateUrl, maxBytes: maxDocumentBytes }));
              if (browserFetch.base64) {
                const fetchedBytes = Buffer.from(browserFetch.base64, 'base64');
                if (hasPdfSignature(fetchedBytes)) return { bytes: fetchedBytes, contentType: 'application/pdf' };
              }
              responseNotes.push(`fetch na sessão: ${browserFetch.status ?? 'erro'} ${browserFetch.contentType ?? ''} ${browserFetch.sizeBytes ?? 0} bytes início=${browserFetch.prefixHex ?? browserFetch.error ?? 'indisponível'}`);

              const html = bytes.subarray(0, 200_000).toString('utf8');
              for (const match of html.matchAll(/(?:src|data|href)\s*=\s*["']([^"']+)["']/gi)) {
                try {
                  const nestedUrl = new URL(match[1].replaceAll('&amp;', '&'), candidateUrl);
                  if (nestedUrl.hostname === target.hostname && !visited.has(nestedUrl.href)) candidates.push(nestedUrl.href);
                } catch {
                  // Ignore non-URL attributes in the eproc document wrapper.
                }
              }
            } catch (error) {
              if (error.permanent) throw error;
              responseNotes.push(`falha ao abrir quadro do documento: ${String(error?.message ?? error).slice(0, 120)}`);
            }
          }
        }
      }

      try {
        return await Promise.race([
          documentPromise,
          (async () => {
            while (remainingMs() > 0 || (transfers > 0 && Date.now() < transferDeadline)) await page.waitForTimeout(250);
          })().then(() => {
            const pages = [page, ...openedPages].flatMap((candidate) => candidate.frames().map((frame) => {
              try {
                const currentUrl = new URL(frame.url());
                const action = currentUrl.searchParams.get('acao');
                return `${currentUrl.origin}${currentUrl.pathname}${action ? `?acao=${action}` : ''}`;
              } catch {
                return 'URL indisponível';
              }
            })).join(' | ');
            const notes = responseNotes.join(' | ') || 'nenhuma resposta relacionada ao documento foi observada';
            throw new Error(`Tempo esgotado aguardando PDF; respostas após o clique: ${notes}; quadros: ${pages || 'nenhum'}.`);
          }),
        ]);
      } catch (error) {
        if (error.permanent) throw error;
        const directPrefix = directBytes.subarray(0, 8).toString('hex') || 'vazio';
        throw new Error(`O link do processo não entregou um PDF válido. Resposta direta: ${directContentType} (${directPrefix}); clique autenticado: ${error.message}`);
      }
    } finally {
      this.context.off('page', onContextPage);
      for (const candidatePage of monitoredPages) {
        candidatePage.removeAllListeners('response');
        candidatePage.removeAllListeners('download');
      }
      for (const openedPage of openedPages) await openedPage.close().catch(() => {});
      await page.close().catch(() => {});
    }
  }

  async close() {
    const context = this.context;
    this.context = null;
    this.page = null;
    this.searchSelector = null;
    if (context) await context.close().catch(() => {});
  }
}

export class TjspEprocBrowserSession extends EprocBrowserSession {
  constructor(options = {}) {
    super({ ...options, tribunal: 'TJSP', hostname: 'eproc1g.tjsp.jus.br' });
  }
}

export class TjmgEprocBrowserSession extends EprocBrowserSession {
  constructor(options = {}) {
    super({ ...options, tribunal: 'TJMG', hostname: 'eproc1g.tjmg.jus.br' });
  }
}

export class Trf2EprocBrowserSession extends EprocBrowserSession {
  constructor(options = {}) {
    super({ ...options, tribunal: 'TRF2', hostname: 'eproc.trf2.jus.br' });
  }
}
