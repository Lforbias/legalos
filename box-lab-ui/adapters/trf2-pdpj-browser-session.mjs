import { chmod, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const portalUrl = 'https://www.jus.br/';
const timeoutMs = 120_000;

function digits(value) {
  return value.replace(/\D/g, '');
}

function displayCnj(value) {
  const clean = digits(value);
  if (clean.length !== 20) return value;
  return `${clean.slice(0, 7)}-${clean.slice(7, 9)}.${clean.slice(9, 13)}.${clean.slice(13, 14)}.${clean.slice(14, 16)}.${clean.slice(16)}`;
}

export class PdpjJusbrBrowserSession {
  constructor({ tribunal, tribunalCode } = {}) {
    if (!['TRF2', 'TRF3'].includes(tribunal) || !/^40[23]$/.test(tribunalCode)) {
      throw new TypeError('Informe TRF2/402 ou TRF3/403 para o conector PDPJ.');
    }
    this.tribunal = tribunal;
    this.tribunalCode = tribunalCode;
    this.profileDirectory = join(homedir(), '.legalos-box-lab', `${tribunal.toLowerCase()}-pdpj-jusbr-profile`);
    this.context = null;
    this.page = null;
    this.opening = null;
  }

  async status() {
    if (!this.context) return { state: 'closed', message: 'A janela local do Portal Jus.br ainda não foi aberta.' };
    const pages = this.context.pages().filter((page) => !page.isClosed());
    for (const page of pages) {
      if (!page.url().includes('jus.br')) continue;
      this.page = page;
      const body = await page.locator('body').innerText().catch(() => '');
      const loginPrompt = /Entrar com gov\.br|CPF\/CNPJ|Você está se autenticando/i.test(body);
      const hasSearch = await page.getByText('Consultar processos', { exact: true }).count().catch(() => 0);
      if (!loginPrompt && hasSearch) return { state: 'authenticated', message: 'Portal Jus.br aberto; a sessão parece autenticada.' };
    }
    return { state: 'login_required', message: 'Faça login manualmente no Portal Jus.br pela janela local.' };
  }

  async open() {
    if (this.opening) return this.opening;
    this.opening = this.openInternal();
    try { return await this.opening; } finally { this.opening = null; }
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
      if (!this.page.url().startsWith(portalUrl)) await this.page.goto(portalUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch {
      return { state: 'login_required', message: 'O Portal Jus.br não carregou. Confira sua conexão e tente novamente.' };
    }
    return this.status();
  }

  async lookup(processNumber) {
    if (!this.context) return { status: 'awaiting_human', reason: 'PDPJ_SESSION_NOT_OPEN', message: 'Abra a janela local do Portal Jus.br e faça login antes da consulta.' };
    const session = await this.status();
    if (session.state !== 'authenticated') return { status: 'awaiting_human', reason: 'PDPJ_LOGIN_REQUIRED', message: session.message };

    const expected = digits(processNumber);
    if (expected.length !== 20 || expected.slice(13, 16) !== this.tribunalCode) {
      return { status: 'failed', reason: `${this.tribunal}_PROCESS_NUMBER_REQUIRED`, message: `Informe um número CNJ do ${this.tribunal} (segmento ${this.tribunalCode.slice(0, 1)}.${this.tribunalCode.slice(1)}) para consultar pelo conector ${this.tribunal}/PDPJ.` };
    }
    let stage = 'abrir a consulta de processos do Jus.br';
    try {
      const consult = this.page.getByText('Consultar processos', { exact: true }).first();
      await consult.click({ timeout: 10_000 });
      stage = 'preencher o número CNJ';
      const numberField = this.page.getByLabel('Número do Processo', { exact: true }).first();
      await numberField.waitFor({ state: 'visible', timeout: 15_000 });
      await numberField.fill(displayCnj(processNumber));
      stage = 'pesquisar no Portal Jus.br';
      await this.page.getByRole('button', { name: 'Buscar', exact: true }).last().click();
      const displayedNumber = displayCnj(processNumber);
      await this.page.getByText(displayedNumber, { exact: false }).first().waitFor({ state: 'visible', timeout: timeoutMs });

      stage = 'abrir os dados do processo';
      const processResult = this.page.getByText(displayedNumber, { exact: false }).first();
      if (await processResult.count()) await processResult.click().catch(() => {});
      await this.page.waitForTimeout(1200);
      const overview = await this.page.locator('body').innerText();
      const title = displayCnj(processNumber);
      if (!digits(overview).includes(expected)) {
        return { status: 'failed', reason: 'PDPJ_RESULT_MISMATCH', message: 'O Portal Jus.br não confirmou o número CNJ consultado.' };
      }

      const eventsTab = this.page.getByText('Movimentos', { exact: true }).last();
      if (await eventsTab.count()) await eventsTab.click().catch(() => {});
      await this.page.waitForTimeout(500);
      const extractedEvents = await this.page.evaluate(() => {
        const candidates = [...document.querySelectorAll('li, [role="listitem"], tr, article')]
          .map((node) => node.innerText.trim().replace(/\s+/g, ' '))
          .filter((text) => text.length > 8 && /\d{1,2}\s+de\s+[a-zçã]+\s+de\s+\d{4}|\d{2}\/\d{2}\/\d{4}/i.test(text));
        return [...new Set(candidates)];
      });
      const events = extractedEvents.map((description) => ({
        number: null,
        date: description.match(/\d{1,2}\s+de\s+[a-zçã]+\s+de\s+\d{4}|\d{2}\/\d{2}\/\d{4}/i)?.[0] ?? '',
        description,
        documents: [],
      }));
      const documentTab = this.page.getByText('Documentos', { exact: true }).last();
      if (await documentTab.count()) await documentTab.click().catch(() => {});
      await this.page.waitForTimeout(350);
      const documents = await this.page.evaluate(() => [...document.querySelectorAll('li, [role="listitem"], tr, article')]
        .map((node) => node.innerText.trim().replace(/\s+/g, ' '))
        .filter((text) => text && text.length < 240 && !/baixar|download|imprimir|documentos/i.test(text))
        .filter((text) => !/pesquise|ordenar|página inicial|consultar processos/i.test(text))
        .filter((text, index, all) => all.indexOf(text) === index)
        .slice(0, 500));
      return {
        status: 'succeeded',
        message: `Consulta somente de leitura concluída no Portal Jus.br para o ${this.tribunal}. O portal retornou ${events.length} movimento(s); documentos listados: ${documents.length}.`,
        data: {
          source: `${this.tribunal} PDPJ (Jus.br)`,
          processNumber: title,
          eventCount: events.length,
          eventNumberCeiling: null,
          completeEventHistory: false,
          events,
          documentCount: documents.length,
          listedDocuments: documents,
          retrievedAt: new Date().toISOString(),
          readOnly: true,
          completenessNote: `Conector experimental ${this.tribunal}/PDPJ pelo Portal Jus.br. Ele listou ${events.length} movimento(s) e ${documents.length} item(ns) na tela, sem confirmar que o histórico esteja completo nem baixar os arquivos. Compare com o processo no portal antes de usar os dados.`,
        },
      };
    } catch (error) {
      const body = await this.page.locator('body').innerText().catch(() => '');
      if (/captcha|verifique que você é humano|não sou um robô/i.test(body)) {
        return { status: 'awaiting_human', reason: 'PDPJ_HUMAN_CHECK', message: 'O Portal Jus.br solicitou uma verificação humana. Conclua-a na janela aberta e reenvie o pedido.' };
      }
      return { status: 'failed', reason: 'PDPJ_LOOKUP_FAILED', message: `Falha ao ${stage}. ${String(error?.message ?? error).split('\n')[0].slice(0, 220)}` };
    }
  }

  async close() {
    const context = this.context;
    this.context = null;
    this.page = null;
    if (context) await context.close().catch(() => {});
  }
}

export class Trf2PdpjBrowserSession extends PdpjJusbrBrowserSession {
  constructor() { super({ tribunal: 'TRF2', tribunalCode: '402' }); }
}

export class Trf3PdpjBrowserSession extends PdpjJusbrBrowserSession {
  constructor() { super({ tribunal: 'TRF3', tribunalCode: '403' }); }
}
