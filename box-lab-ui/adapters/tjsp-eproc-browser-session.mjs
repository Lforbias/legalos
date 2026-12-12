import { chmod, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const maxDocumentBytes = Number(process.env.BOX_LAB_MAX_DOCUMENT_BYTES ?? 100 * 1024 * 1024);
// Um processo que está no eproc abre em segundos; 60 s ainda cobre o tribunal lento sem prender o lote por um que não está.
const processLookupTimeoutMs = Math.max(15_000, Number(process.env.EPROC_LOOKUP_TIMEOUT_MS ?? 60_000) || 60_000);
const sessionOpenTimeoutMs = 30_000;
const documentRequestTimeoutMs = 10_000;
const documentCaptureTimeoutMs = 15_000;
const documentCaptureBatchSize = Math.max(1, Math.min(20, Number(process.env.BOX_LAB_DOCUMENTS_PER_SYNC ?? 5) || 5));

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

function valueAfterLabel(text, label) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const normalizedLabel = label.toLocaleLowerCase('pt-BR').replace(/:$/, '');
  const index = lines.findIndex((line) => line.toLocaleLowerCase('pt-BR').replace(/:$/, '') === normalizedLabel);
  return index < 0 ? null : lines[index + 1] ?? null;
}

export class EprocBrowserSession {
  constructor({ tribunal, hostname, syncStates = new Map(), persist = async () => {}, saveDocument = async () => {} } = {}) {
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
          const reportedTotal = totalMatch ? Number(totalMatch[1]) : null;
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
        for (let attempt = 0; attempt < 20; attempt += 1) {
          await page.waitForTimeout(250);
          const currentFrameTexts = await Promise.all(page.frames().map((frame) => frame.locator('body').innerText({ timeout: 1_000 }).catch(() => '')));
          const currentNumbers = currentFrameTexts.flatMap((content) => content.match(/\b\d{7}[-.\s]\d{2}[.\-\s]\d{4}[.\-\s]\d[.\-\s]\d{2}[.\-\s]\d{4}\b/g) ?? []).map(digits).filter((number) => number.length === 20);
          const currentSignature = [...new Set(currentNumbers)].sort().join(',');
          if (currentSignature && currentSignature !== signature) { pageChanged = true; break; }
        }
        if (!pageChanged) { paginationIssue = 'O eproc recebeu o avanço, mas manteve os mesmos 50 processos após 5 segundos.'; break; }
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
      await search.press('Enter');
      stage = 'aguardar o resultado do processo';
      // Termina assim que a capa do processo aparece OU o eproc avisa que não achou: um processo que não está neste
      // sistema (ex.: ainda no e-SAJ ou físico) não pode prender a sessão por 2 minutos.
      const outcome = await this.page.waitForFunction(
        (expectedDigits) => {
          const cover = document.querySelector('#fldCapa');
          if (cover && cover.innerText.replace(/\D/g, '').includes(expectedDigits)) return 'found';
          const text = (document.body?.innerText ?? '').slice(0, 20000);
          if (/processo\s+(n[ãa]o\s+(foi\s+)?encontrado|inexistente)|nenhum\s+(processo|registro)\s+(foi\s+)?encontrado|n[ãa]o\s+h[áa]\s+processos?|processo\s+n[ãa]o\s+localizado/i.test(text)) return 'not_found';
          if (/sem\s+permiss[ãa]o|acesso\s+negado|segredo\s+de\s+justi[çc]a|sigilos/i.test(text) && !cover) return 'restricted';
          return false;
        },
        expected,
        { timeout: processLookupTimeoutMs },
      ).then((handle) => handle.jsonValue());
      if (outcome === 'not_found') {
        return { status: 'not_found', reason: 'EPROC_PROCESS_NOT_FOUND', message: `O ${this.label} informou que o processo ${displayCnj(processNumber)} não foi encontrado neste sistema (pode estar no e-SAJ, ser físico ou de outro grau).` };
      }
      if (outcome === 'restricted') {
        return { status: 'restricted', reason: 'EPROC_PROCESS_RESTRICTED', message: `O ${this.label} não mostrou o processo ${displayCnj(processNumber)} para esta credencial (sigilo ou sem permissão).` };
      }

      stage = 'ler os eventos e anexos do processo';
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
              const typeMatch = labelText.match(/\b(?:do tipo|tipo)\s+(pdf|html)\b/i);
              const nameMatch = labelText.match(/documento\s+(.+?)\s+do tipo/i);
              const extensionMatch = remoteDocumentId.match(/\.(pdf|html?)$/i);
              const type = (typeMatch?.[1] ?? extensionMatch?.[1] ?? 'pdf').toLowerCase().replace(/^htm$/, 'html');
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
        return { cover, rows };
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
        return { status: 'failed', reason: 'EPROC_EVENTS_NOT_FOUND', message: 'O processo abriu, mas a lista de eventos não foi reconhecida.' };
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
      if (!completeEventHistory) {
        if (syncState) {
          syncState.lastCheckedAt = now;
          syncState.lastHistoryComplete = false;
          await this.persist();
        }
        return {
          status: 'succeeded',
          message: 'A lista de eventos parece incompleta; o ponto de sincronização não foi avançado para evitar perder eventos.',
          data: {
            source: `${this.tribunal} eproc`,
            processNumber: displayCnj(displayedCnj),
            class: valueAfterLabel(extracted.cover, 'Classe da ação'),
            competence: valueAfterLabel(extracted.cover, 'Competência'),
            filedAt: valueAfterLabel(extracted.cover, 'Data de autuação'),
            caseStatus: valueAfterLabel(extracted.cover, 'Situação'),
            courtUnit: valueAfterLabel(extracted.cover, 'Órgão Julgador'),
            eventCount: allEvents.length,
            eventNumberCeiling: highestEventNumber,
            documentCount: allEvents.reduce((total, event) => total + event.documents.length, 0),
            completeEventHistory: false,
            events: serializeUnstoredEvents(),
            incremental: {
              mode: syncState ? 'incomplete' : 'baseline_pending',
              baselineEventNumber: syncState?.baselineEventNumber ?? null,
              previousLastSeenEventNumber: syncState?.lastSeenEventNumber ?? null,
              lastSeenEventNumber: syncState?.lastSeenEventNumber ?? null,
              currentEventCount: allEvents.length,
              completeEventHistory: false,
              newEvents: [],
              documentsSaved: [],
              pendingDocuments: [],
              message: 'A tabela precisa apresentar o histórico completo antes de sincronizar anexos.',
            },
            retrievedAt: now,
            readOnly: true,
          },
        };
      }

      let mode = 'incremental';
      if (!syncState) {
        mode = 'baseline';
        syncState = {
          processNumber: displayCnj(displayedCnj),
          initializedAt: now,
          lastCheckedAt: now,
          baselineEventNumber: highestEventNumber,
          lastSeenEventNumber: highestEventNumber,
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

      if (mode === 'incremental' && !completeEventHistory) {
        syncState.lastCheckedAt = now;
        syncState.lastHistoryComplete = false;
        await this.persist();
        incremental.message = 'A lista do eproc parece incompleta; não avancei o ponto de sincronização para não pular eventos.';
      } else {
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
              const extension = remoteDocument.type === 'pdf' ? 'pdf' : 'html';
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
              const extension = remoteDocument.type === 'pdf' ? 'pdf' : 'html';
              existingDocument.fileName = existingDocument.fileName.replace(/\.(?:pdf|html?)$/i, `.${extension}`);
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

        const allPendingEntries = Object.values(syncState.documents)
          .filter((document) => document.status === 'pending' || document.status === 'failed')
          .sort((a, b) => Number(a.attempts ?? 0) - Number(b.attempts ?? 0)
            || Date.parse(a.lastAttemptAt ?? a.discoveredAt ?? 0) - Date.parse(b.lastAttemptAt ?? b.discoveredAt ?? 0)
            || Number(b.eventNumber) - Number(a.eventNumber));
        const pendingEntries = allPendingEntries.slice(0, documentCaptureBatchSize);
        let completedDocumentAttempts = 0;
        const reportDocumentProgress = async (document) => {
          completedDocumentAttempts += 1;
          const message = `Processando anexos do eproc: lote ${completedDocumentAttempts}/${pendingEntries.length} de ${allPendingEntries.length} pendentes · evento #${document.eventNumber} · ${document.label}.`;
          try { await onProgress?.(message); } catch { /* Progress reporting must not interrupt document capture. */ }
        };
        for (const document of pendingEntries) {
          document.attempts += 1;
          document.lastAttemptAt = new Date().toISOString();
          const remoteDocument = currentDocumentLinks.get(document.documentKey);
          if (!remoteDocument) {
            incremental.pendingDocuments.push({
              documentKey: document.documentKey,
              eventNumber: document.eventNumber,
              fileName: document.fileName,
              status: document.status,
              message: 'O anexo não apareceu na lista atual do eproc; será verificado de novo na próxima consulta.',
            });
            await reportDocumentProgress(document);
            continue;
          }

          try {
            const fetched = await this.fetchEventDocument(remoteDocument.href, remoteDocument.type);
          if (fetched.bytes.length > maxDocumentBytes) throw Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
            const bytes = fetched.bytes;
            if (!bytes.length) throw new Error('O eproc retornou um documento vazio.');
            const contentType = fetched.contentType;
            if (remoteDocument.type === 'pdf' && !hasPdfSignature(bytes)) {
              throw new Error('A resposta do eproc não parece ser um PDF válido.');
            }

            await this.saveDocument(document.documentKey, bytes);
            document.status = 'saved';
            document.savedAt = new Date().toISOString();
            document.sizeBytes = bytes.length;
            document.sha256 = createHash('sha256').update(bytes).digest('hex');
            document.contentType = contentType || (remoteDocument.type === 'pdf' ? 'application/pdf' : 'text/html');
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
        if (allPendingEntries.length > pendingEntries.length) {
          incremental.pendingDocuments.push({
            status: 'pending',
            message: `${allPendingEntries.length - pendingEntries.length} anexo(s) aguardam os próximos lotes de captura.`,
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
              sizeBytes: document?.sizeBytes ?? null,
              sha256: document?.sha256 ?? null,
              downloadPath: document?.downloadPath ?? null,
              lastError: document?.lastError ?? null,
            };
          }),
        }));

        const pendingTotal = Object.values(syncState.documents).filter((document) => document.status === 'pending' || document.status === 'failed').length;
        if (completeEventHistory) {
          syncState.lastSeenEventNumber = Math.max(previousLastSeenEventNumber, highestEventNumber);
          syncState.lastHistoryComplete = true;
        }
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
          ? `Lote de anexos tentado: ${pendingEntries.length}/${allPendingEntries.length}.`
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
        await this.persist();
      }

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
    const deadline = Date.now() + documentCaptureTimeoutMs;
    const remainingMs = () => Math.max(0, deadline - Date.now());
    const directTimeoutMs = Math.min(documentRequestTimeoutMs, remainingMs());
    if (directTimeoutMs <= 0) throw new Error('Tempo limite de 15 segundos para capturar o documento atingido.');
    const target = new URL(href);
    if (target.hostname !== this.hostname || target.searchParams.get('acao') !== 'acessar_documento') {
      throw new Error('O link do documento não pertence ao endpoint esperado do eproc.');
    }

    const referer = this.page?.url()?.startsWith(this.eprocHome) ? this.page.url() : this.eprocHome;
    const directResponse = await this.context.request.get(target.href, {
      timeout: directTimeoutMs,
      headers: { Referer: referer },
    });
    if (!directResponse.ok()) throw new Error(`O eproc respondeu HTTP ${directResponse.status()} ao abrir o documento.`);
    const directHeaders = directResponse.headers();
    const directLength = Number(directHeaders['content-length'] ?? 0);
    if (directLength > maxDocumentBytes) throw Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
    const directBytes = await directResponse.body();
    if (directBytes.length > maxDocumentBytes) throw Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
    const directContentType = (directHeaders['content-type'] ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
    if (expectedType !== 'pdf') return { bytes: directBytes, contentType: directContentType };
    if (hasPdfSignature(directBytes)) return { bytes: directBytes, contentType: 'application/pdf' };

    return this.fetchPdfByProcessLink(target, referer, directContentType, directBytes, deadline);
  }

  async fetchPdfByProcessLink(target, referer, directContentType, directBytes, deadline) {
    const expectedDocumentId = target.searchParams.get('doc');
    const remainingMs = () => Math.max(0, deadline - Date.now());
    const withinDeadline = (maxMs) => {
      const remaining = remainingMs();
      if (remaining <= 0) throw new Error('Tempo limite de 20 segundos para capturar o documento atingido.');
      return Math.min(maxMs, remaining);
    };
    const withRemainingTime = async (promise) => {
      const timeoutMs = remainingMs();
      if (timeoutMs <= 0) throw new Error('Tempo limite de 15 segundos para capturar o documento atingido.');
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Tempo limite de 15 segundos para capturar o documento atingido.')), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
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
          const length = Number(headers['content-length'] ?? 0);
          if (length > maxDocumentBytes) {
            rejectDocument(Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true }));
            return;
          }
          const bytes = await response.body();
          if (bytes.length > maxDocumentBytes) {
            rejectDocument(Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true }));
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
              throw Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
            }
            chunks.push(chunk);
          }
          const bytes = Buffer.concat(chunks);
          if (!hasPdfSignature(bytes)) throw new Error('O arquivo baixado pelo navegador não contém um PDF válido.');
          resolveDocument({ bytes, contentType: 'application/pdf' });
        })().catch((error) => {
          if (error.permanent) rejectDocument(error);
          else if (responseNotes.length < 8) responseNotes.push(String(error?.message ?? error).slice(0, 160));
        });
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
                timeout: withinDeadline(documentRequestTimeoutMs),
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
                throw Object.assign(new Error(`O documento excede o limite local de ${Math.floor(maxDocumentBytes / 1024 / 1024)} MiB.`), { permanent: true });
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

              const html = bytes.toString('utf8');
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
          page.waitForTimeout(remainingMs()).then(() => {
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
