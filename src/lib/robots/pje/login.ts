import type { Page, Request } from "playwright-core";
import { totpCode, totpStep, TOTP_PERIOD } from "@/lib/security/totp";
import { onlyDigits } from "@/lib/validation/br-documents";
import { describeSignature, pageSerializable, redactText, sanitizeSignature, type PageSignature } from "./signature";
import { submitCertificateLogin, type PjeOfficeSigner } from "./pjeoffice";
import { PJE_SSO_ORIGIN, pjeLoginUrl, type PjeTarget } from "./targets";
import { chromiumNetError, isServiceMessage, isTransientStatus, watchDocuments } from "../net-error";
import { slowStepTimeoutMs } from "../proxy";

/**
 * Login no PJe pelo SSO do PDPJ (Keycloak): CPF/CNPJ + senha e, quando o portal pede, o código do 2º fator (TOTP).
 * Regras que não mudam: nunca repetir senha errada (bloqueia a conta), nunca resolver captcha, nunca adivinhar tela
 * desconhecida (para e devolve a "assinatura" da tela para diagnóstico).
 */
export type PjeCredentials = { document: string; password: string; otpSecret?: string | null; certificateAuth?: boolean };
export type LoginFailureCode = "BAD_CREDENTIALS" | "ACCOUNT_BLOCKED" | "OTP_NOT_CONFIGURED" | "OTP_MISSING" | "OTP_REJECTED" | "CERTIFICATE_REQUIRED" | "CERTIFICATE_REJECTED" | "NEEDS_PERSON" | "UNKNOWN_PAGE" | "TIMEOUT" | "NETWORK";
export type LoginOutcome =
  | { ok: true; signature: PageSignature }
  | { ok: false; code: LoginFailureCode; message: string; retryable: boolean; signature: PageSignature | null; /** Causa técnica curta (ex.: net::ERR_CONNECTION_RESET), sem dados pessoais. */ detail?: string; /** Falhou ao abrir o portal, antes de qualquer credencial ser enviada. */ atOpen?: boolean };
export type LoginProgress = (message: string, level?: "INFO" | "SUCCESS" | "WARN" | "ERROR") => void | Promise<void>;
export type LoginOptions = {
  /** Palavras do nome da pessoa, retiradas das assinaturas de tela. */
  names?: string[];
  /** Passos TOTP já usados com esta credencial (o portal recusa o mesmo código duas vezes). Atualizado por esta função. */
  usedOtpSteps?: Set<number>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Tempo máximo de cada etapa (padrão 40 s). */
  stepTimeoutMs?: number;
  /** Atualizações sanitizadas para o terminal de acompanhamento; nunca recebe valores dos campos. */
  onProgress?: LoginProgress;
  /** Assinador A1 do cofre: faz o papel do PJeOffice no login por certificado do SSO. */
  certificateSigner?: PjeOfficeSigner;
  /** Uso interno: já refez a entrada uma vez porque o PJe pediu a autenticação de novo depois do login. */
  reauthenticated?: boolean;
  /** Quando o portal não abre a tempo, testa a saída (país do proxy e resposta do tribunal) para separar proxy de tribunal. */
  diagnoseNetwork?: boolean;
  /** Saída lenta (proxy): mais tempo para abrir o portal e para cada etapa; segue assim que a tela responde. */
  slowNetwork?: boolean;
};

/** Testes rápidos pela mesma saída do navegador (mesmo proxy). Só mostra país, status HTTP e tempo; nada da pessoa. */
async function networkProbe(page: Page, target: PjeTarget): Promise<string> {
  const req = page.context().request;
  const timed = async (url: string, method: "GET" | "HEAD") => {
    const t0 = Date.now();
    try {
      const r = await req.fetch(url, { method, timeout: 15_000, maxRedirects: 0, failOnStatusCode: false });
      return { status: r.status(), ms: Date.now() - t0, body: method === "GET" ? (await r.text().catch(() => "")).trim().slice(0, 8) : "" };
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      return { status: 0, ms: Date.now() - t0, body: "", error: /timeout/i.test(raw) ? "sem resposta em 15 s" : (raw.split("\n")[0] ?? "").slice(0, 80) };
    }
  };
  const geo = await timed("https://ipinfo.io/country", "GET");
  const court = await timed(`${target.origin}/`, "HEAD");
  const sso = await timed(`${PJE_SSO_ORIGIN}/`, "HEAD");
  const fmt = (label: string, r: Awaited<ReturnType<typeof timed>>) => `${label}: ${r.status ? `HTTP ${r.status} em ${(r.ms / 1000).toFixed(1)} s` : r.error}`;
  return [geo.status === 200 && /^[A-Z]{2}$/.test(geo.body) ? `saída pelo país ${geo.body}` : fmt("teste de país", geo), fmt("tribunal", court), fmt("SSO nacional", sso)].join(" · ");
}

type PageState = { kind: "PJE_HOME" | "LOGIN_FORM" | "OTP" | "OTP_SETUP" | "CAPTCHA" | "APP" | "UNKNOWN"; host: string; errorText: string };

/** Roda DENTRO da página: classifica a tela atual. Sem referências externas (é serializada). */
export function detectState({ ssoHost, appHost }: { ssoHost: string; appHost: string }): PageState {
  function vis(el: Element | null): boolean {
    if (!el) return false;
    const h = el as HTMLElement;
    const st = getComputedStyle(h);
    return st.display !== "none" && st.visibility !== "hidden" && (h.offsetWidth > 0 || h.offsetHeight > 0 || h.getClientRects().length > 0);
  }
  function any(sel: string) { return Array.from(document.querySelectorAll(sel)).some(vis); }
  const errorText = Array.from(document.querySelectorAll(".alert-error, .alert-danger, .kc-feedback-text, #input-error, #input-error-username, #input-error-password, #input-error-otp-code, .pf-m-error, [role='alert']"))
    .filter(vis)
    .map((e) => (e.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" | ")
    .slice(0, 300);
  const host = location.host;
  if (any("iframe[src*='recaptcha'], iframe[src*='hcaptcha'], .g-recaptcha, .h-captcha, [data-sitekey]")) return { kind: "CAPTCHA", host, errorText };
  if (any("#kc-totp-secret-key, #kc-totp-secret-qr-code, input[name='totp'], input#totp")) return { kind: "OTP_SETUP", host, errorText };
  if (any("input[name='otp'], input#otp")) return { kind: "OTP", host, errorText };
  if (any("#username") && any("#password")) return { kind: "LOGIN_FORM", host, errorText };
  if (host === appHost && any("#btnSsoPdpj, button[aria-label*='PDPJ'], button[title*='PDPJ']")) return { kind: "PJE_HOME", host, errorText };
  // Área logada só com sinal positivo: fora da página de login e com conteúdo. Página vazia no endereço do PJe
  // (bloqueio 403 por país/rede, tela em branco ou redirecionamento em curso) não é login.
  if (host === appHost) {
    // Pré-cadastro: o SSO aceitou, mas a pessoa não tem cadastro neste PJe. Não é área logada.
    const onLoginPage = /\/login\.seam$/i.test(location.pathname) || /\/publico\/usuario\/(cadastro|ssoCadastroCallback)/i.test(location.pathname);
    const text = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
    const head = `${document.title} ${text.slice(0, 300)}`;
    const blocked = /\b403\b|forbidden|access denied|acesso negado|request blocked/i.test(head);
    // Tela de erro do servidor no endereço do PJe (mesmo com HTTP 200) também não é login.
    const errorPage = /bad gateway|service (temporarily )?unavailable|gateway time-?out|internal server error|too many requests|HTTP Status (429|5\d\d)/i.test(head)
      || (text.length < 600 && /sistema (est[aá] )?(indispon[ií]vel|em manuten[cç][aã]o)/i.test(head));
    return { kind: onLoginPage || blocked || errorPage || text.length < 10 ? "UNKNOWN" : "APP", host, errorText };
  }
  if (host !== ssoHost) return { kind: "UNKNOWN", host, errorText };
  return { kind: "UNKNOWN", host, errorText };
}

/** Roda DENTRO da página: só estrutura da tela, nenhum valor digitado. */
export const collectSignature = (): PageSignature => ({
  host: location.host,
  path: location.pathname,
  title: document.title,
  headings: Array.from(document.querySelectorAll("h1, h2, h3")).map((e) => (e.textContent || "").trim()).filter(Boolean).slice(0, 8),
  fields: Array.from(document.querySelectorAll("input, select, textarea")).map((e) => {
    const i = e as HTMLInputElement;
    return `${e.tagName.toLowerCase()}:${i.type || ""}:${i.name || i.id || ""}`;
  }).slice(0, 20),
  buttons: Array.from(document.querySelectorAll("button, input[type='submit'], input[type='button'], a.btn")).map((e) => ((e as HTMLInputElement).value || e.textContent || "").trim()).filter(Boolean).slice(0, 12),
});

/** Com um envio sem resposta o Chromium segura o `evaluate`: sem prazo, o robô ficaria preso na leitura da tela. */
function bounded<T>(promise: Promise<T>, ms = 3_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("tela sem resposta")), ms); })]).finally(() => clearTimeout(timer));
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const BLOCKED = /bloquead|excedeu|muitas tentativas|temporariamente|suspens/i;

type ReadState = () => Promise<PageState | null>;

/** Espera até `until` ser verdadeiro para o estado da tela (ou esgotar o tempo). */
async function waitFor(read: ReadState, until: (s: PageState) => boolean, timeoutMs: number, sleep: (ms: number) => Promise<void>): Promise<PageState | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const s = await read();
    if (s && until(s)) return s;
    await sleep(400);
  }
  return null;
}

export async function loginPje(page: Page, target: PjeTarget, creds: PjeCredentials, opts: LoginOptions = {}): Promise<LoginOutcome> {
  const names = opts.names ?? [];
  const usedOtp = opts.usedOtpSteps ?? new Set<number>();
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const slow = Boolean(opts.slowNetwork);
  // Pelo proxy (saída lenta) cada etapa espera o quanto for preciso; o teto só evita ficar preso se o tribunal cair.
  const slowMs = slowStepTimeoutMs();
  const timeout = opts.stepTimeoutMs ?? (slow ? slowMs : 40_000);
  const openTimeout = slow ? slowMs : 45_000;
  const sig = async (): Promise<PageSignature | null> => {
    try {
      return sanitizeSignature(await bounded(page.evaluate(collectSignature)), names);
    } catch {
      return null;
    }
  };
  const docs = watchDocuments(page);
  let netFailure = "";
  const onRequestFailed = (request: Request) => {
    try {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      const reason = request.failure()?.errorText ?? "";
      if (!/ERR_ABORTED/i.test(reason)) netFailure = chromiumNetError(reason) ?? "falha de navegação";
    } catch { /* quadro já fechado */ }
  };
  try { page.on("requestfailed", onRequestFailed); } catch { /* contexto fechando */ }
  /** Causa passageira da tela atual (erro do navegador ou status HTTP da página), se houver. */
  const transientCause = (): string => {
    try {
      if (page.url().startsWith("chrome-error:")) return netFailure || "página de erro do navegador";
      const status = docs.status(page);
      return isTransientStatus(status) ? `HTTP ${status}` : "";
    } catch {
      return "";
    }
  };
  const read: ReadState = async () => {
    try {
      const s = await bounded(page.evaluate(pageSerializable(detectState), { ssoHost: new URL(PJE_SSO_ORIGIN).host, appHost: new URL(target.origin).host }));
      // Página de erro (403, 429, 5xx) no endereço do PJe nunca é área logada, mesmo com texto na tela.
      return s.kind === "APP" && isTransientStatus(docs.status(page)) ? { ...s, kind: "UNKNOWN" } : s;
    } catch {
      return null; // a página estava navegando
    }
  };

  const fail = async (code: LoginFailureCode, message: string, retryable: boolean, detail?: string): Promise<LoginOutcome> => ({ ok: false, code, message, retryable, signature: await sig(), ...(detail ? { detail } : {}) });

  const failWithLog = async (code: LoginFailureCode, message: string, retryable: boolean, detail?: string): Promise<LoginOutcome> => {
    // Tempo esgotado ou tela estranha por cima de um erro do servidor é falha passageira, não mudança de tela.
    const cause = code === "TIMEOUT" || code === "UNKNOWN_PAGE" ? transientCause() : "";
    if (cause) {
      code = "NETWORK";
      retryable = true;
      message = `O portal do PJe respondeu com erro (${cause}). O sistema tentará de novo.`;
      detail = cause;
    }
    await opts.onProgress?.(message, code === "NEEDS_PERSON" || code === "OTP_NOT_CONFIGURED" || code === "OTP_MISSING" ? "WARN" : "ERROR");
    return fail(code, message, retryable, detail);
  };

  /** Trecho do texto visível da tela (sem números, e-mails nem nome da pessoa), para diagnosticar telas desconhecidas. */
  const screenText = async () => {
    try {
      const raw = await bounded(page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 400)));
      return redactText(raw, names).slice(0, 200);
    } catch {
      return "";
    }
  };
  /** Onde a tela parou (endereço sem query, status HTTP, campos, botões e texto sem dados pessoais), para a próxima rodada mostrar a causa. */
  const logScreen = async (text: string) => {
    const status = docs.status(page);
    for (const line of describeSignature(await sig())) await opts.onProgress?.(line, "WARN");
    if (status) await opts.onProgress?.(`Resposta da página: HTTP ${status}.`, "WARN");
    if (text) await opts.onProgress?.(`Texto da tela: "${text}"`, "WARN");
  };
  const failOpen = async (message: string, retryable: boolean, detail?: string): Promise<LoginOutcome> => {
    const out = await failWithLog("NETWORK", message, retryable, detail);
    return out.ok ? out : { ...out, atOpen: true };
  };
  const failUnknown = async (message: string) => {
    const text = await screenText();
    const blank = !text && !(await bounded(page.evaluate(() => Boolean(document.querySelector("input,select,textarea,button,iframe")))).catch(() => false));
    if (blank) return failWithLog("TIMEOUT", "O PJe demorou demais e não mostrou a tela. O sistema tentará de novo.", true);
    await logScreen(text);
    return failWithLog("UNKNOWN_PAGE", message, false, text ? `texto: ${text}`.slice(0, 240) : undefined);
  };

  /** Depois de um envio: erro que já estava na tela antes não conta como resposta. */
  const freshError = (s: PageState, before: string) => (s.errorText && s.errorText !== before ? s.errorText : "");

  const openPortal = async (): Promise<LoginOutcome | null> => {
  try {
    await opts.onProgress?.(`Abrindo o portal oficial do ${target.key.toUpperCase()}.`);
    // Pelo proxy, não espera a página inteira: segue quando o portal começa a responder e a tela é identificada abaixo.
    const response = await page.goto(pjeLoginUrl(target), { waitUntil: slow ? "commit" : "domcontentloaded", timeout: openTimeout });
    if (response?.status() === 403) {
      // Alguns firewalls respondem 403 com um desafio em JavaScript que o navegador resolve e recarrega sozinho.
      await opts.onProgress?.("O portal respondeu 403 (bloqueio); aguardando alguns segundos caso seja um desafio automático do firewall.", "WARN");
      const firstUrl = page.url();
      await page.waitForURL((u) => u.toString() !== firstUrl, { timeout: 15_000 }).catch(() => undefined);
      if (page.url() === firstUrl) {
        const headers = response.headers();
        const title = await page.title().catch(() => "");
        const body = await page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120)).catch(() => "");
        const detail = [`HTTP 403`, headers["server"] ? `server=${headers["server"]}` : "", headers["x-amzn-waf-action"] || headers["x-amz-cf-id"] ? "AWS" : "", headers["cf-ray"] ? "Cloudflare" : "", title ? `título "${redactText(title, names).slice(0, 60)}"` : "", body ? `texto "${redactText(body, names)}"` : "página vazia"].filter(Boolean).join(" · ");
        await opts.onProgress?.(`Diagnóstico do bloqueio: ${detail}.`, "WARN");
        return failOpen("O firewall do PJe deste tribunal recusou o acesso do robô (HTTP 403), em geral pelo endereço do servidor. O caminho é pedir à TI do tribunal a liberação do IP do servidor; enquanto isso, acompanhe pelo Diário.", true, detail.slice(0, 240));
      }
      await opts.onProgress?.("O desafio do firewall foi resolvido pelo navegador; seguindo para o login.");
    }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const net = chromiumNetError(raw);
    const detail = net ?? (/timeout/i.test(raw) ? `tempo esgotado (${openTimeout >= 120_000 ? `${Math.round(openTimeout / 60_000)} min` : `${openTimeout / 1000} s`}) ao abrir a página de login` : (raw.split("\n")[0] ?? "").slice(0, 160));
    // Firewalls como o Akamai (TRF3) derrubam a conexão em vez de responder 403 quando recusam o acesso.
    const blocked = Boolean(net && /ERR_(HTTP2_PROTOCOL_ERROR|CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|CONNECTION_REFUSED|SSL_PROTOCOL_ERROR)/.test(net));
    await opts.onProgress?.(`Diagnóstico da conexão: ${detail || "sem detalhe"}.`, "WARN");
    if (opts.diagnoseNetwork && !blocked) {
      let where = "";
      try {
        const u = new URL(page.url());
        if (u.protocol.startsWith("http")) where = `${u.host}${u.pathname}`.slice(0, 80);
      } catch {}
      const probe = await networkProbe(page, target).catch(() => "");
      await opts.onProgress?.(`Teste da saída: ${where ? `a página parou em ${where} · ` : "a página não chegou a carregar · "}${probe || "sem resultado"}.`, "WARN");
    }
    if (blocked) {
      return failOpen("O PJe deste tribunal derrubou a conexão do robô antes de mostrar a página: é como o firewall desse tribunal recusa um acesso. O caminho é pedir à TI do tribunal a liberação do IP do servidor; enquanto isso, acompanhe pelo Diário.", true, detail);
    }
    return failOpen("Não foi possível abrir o PJe do tribunal agora. O sistema tentará de novo.", true, detail);
  }
  return null;
  };

  const authenticate = async (): Promise<LoginOutcome> => {
  await opts.onProgress?.("Portal respondeu; identificando a etapa de autenticação.");
  let s = await waitFor(read, (x) => x.kind !== "UNKNOWN" || Boolean(x.errorText), slow ? openTimeout : 30_000, sleep);
  if (!s) {
    await logScreen(await screenText());
    return failWithLog("TIMEOUT", "A tela de login do PJe não carregou a tempo.", true);
  }
  await opts.onProgress?.(`Tela identificada: ${s.kind === "PJE_HOME" ? "entrada do PJe" : s.kind === "LOGIN_FORM" ? "autenticação por certificado ou credenciais" : s.kind === "OTP" ? "código do autenticador" : s.kind === "OTP_SETUP" ? "configuração do autenticador necessária" : s.kind === "CAPTCHA" ? "verificação humana" : s.kind === "APP" ? "área autenticada" : "tela inesperada"}.`);
  if (s.kind === "CAPTCHA") return failWithLog("NEEDS_PERSON", "O PJe pediu uma verificação de segurança (captcha). O LegalOS não resolve captcha: entre uma vez pelo navegador e tente de novo mais tarde.", false);
  if (s.kind === "PJE_HOME") {
    await opts.onProgress?.("Encaminhando para a autenticação central da PDPJ.");
    const before = s.errorText;
    await page.locator("#btnSsoPdpj").click();
    s = (await waitFor(read, (x) => (x.kind !== "UNKNOWN" && x.kind !== "PJE_HOME") || Boolean(freshError(x, before)), timeout, sleep)) ?? (await read());
    if (!s || s.kind === "PJE_HOME") return failWithLog("TIMEOUT", "O PJe demorou para abrir a autenticação da PDPJ.", true);
  }
  if (creds.certificateAuth && s.kind === "LOGIN_FORM") {
    const before = s.errorText;
    let certificateButton = page.getByRole("button", { name: /certificado\s+digital/i }).first();
    if (!(await certificateButton.count())) certificateButton = page.locator("input[type='button'][value*='Certificado' i], button:has-text('Certificado Digital'), a:has-text('Certificado Digital')").first();
    if (!opts.certificateSigner && !(await certificateButton.count())) return failWithLog("CERTIFICATE_REQUIRED", "O PJe abriu a tela de senha sem oferecer entrada por certificado. O certificado foi apresentado pelo navegador, mas o portal não iniciou a autenticação.", false);
    if (opts.certificateSigner) {
      await opts.onProgress?.("Assinando o desafio do PJe com o certificado A1 do cofre (no lugar do PJeOffice).");
      const step = await submitCertificateLogin(page, opts.certificateSigner);
      if (!step.ok) {
        if (step.missing) return failWithLog("TIMEOUT", "O PJe não mostrou a opção de certificado a tempo. O sistema tentará de novo.", true, step.detail);
        if (step.reason === "NO_CHALLENGE") {
          await opts.onProgress?.(`Diagnóstico: ${step.detail ?? "sem detalhe"}.`, "WARN");
          return failUnknown("A tela de login do PJe não trouxe o desafio do certificado. O robô parou para não errar.");
        }
        if (step.reason === "CALLBACK_REFUSED") return failWithLog("CERTIFICATE_REJECTED", "O PJe recusou a assinatura do certificado digital. Confira se o certificado está válido e cadastrado no PJe.", false, step.detail);
        return failWithLog("NETWORK", "Não foi possível enviar a assinatura do certificado ao PJe agora. O sistema tentará de novo.", true, step.detail);
      }
      await opts.onProgress?.("Assinatura aceita pelo SSO; enviando o formulário de entrada.");
    } else {
      await opts.onProgress?.("Selecionando a opção de entrada por certificado digital.");
      await certificateButton.click();
    }
    // Depois do envio o SSO pode passar por telas intermediárias (redirecionamentos, carregamento): espera uma tela reconhecível.
    s = (await waitFor(read, (x) => (x.kind !== "LOGIN_FORM" && x.kind !== "UNKNOWN") || Boolean(freshError(x, before)), timeout, sleep)) ?? (await read());
    if (!s) return failWithLog("TIMEOUT", "O PJe demorou demais para iniciar o login por certificado.", true);
    if (s.kind === "LOGIN_FORM") {
      const error = freshError(s, before);
      // Recusa só com mensagem na tela; sem ela, o portal está lento ou instável.
      if (!error) return failWithLog("TIMEOUT", "O PJe não respondeu ao login por certificado a tempo. O sistema tentará de novo.", true);
      if (isServiceMessage(error)) return failWithLog("NETWORK", "O PJe informou instabilidade no portal. O sistema tentará de novo.", true);
      if (BLOCKED.test(error)) return failWithLog("ACCOUNT_BLOCKED", "O PJe informou bloqueio ou excesso de tentativas. O LegalOS parou para não agravar. Aguarde e confira o acesso direto no portal.", false);
      return failWithLog("CERTIFICATE_REJECTED", `O PJe recusou o certificado digital. Mensagem do portal: ${redactText(error, names).slice(0, 160)}`, false);
    }
    if (s.kind === "CAPTCHA") return failWithLog("NEEDS_PERSON", "O PJe pediu uma verificação de segurança (captcha). O LegalOS não resolve captcha: entre uma vez pelo navegador e tente de novo mais tarde.", false);
    if (s.kind === "UNKNOWN") return failUnknown("Depois do certificado o PJe mostrou uma tela que o robô não reconhece. Ele parou para não errar.");
  }
  if (creds.certificateAuth && s.kind === "APP") {
    await page.waitForLoadState("load", { timeout: slow ? slowMs : 20_000 }).catch(() => undefined);
    const final = await sig();
    await opts.onProgress?.("Login confirmado pelo portal; área autenticada detectada.", "SUCCESS");
    return { ok: true, signature: final ?? { host: s.host, path: "", title: "", headings: [], fields: [], buttons: [] } };
  }
  // Com certificado, o SSO pode devolver a página de entrada do PJe sem pedir o autenticador: tratada mais abaixo.
  if (s.kind !== "LOGIN_FORM" && !(creds.certificateAuth && (s.kind === "OTP" || s.kind === "OTP_SETUP" || s.kind === "PJE_HOME"))) return failUnknown("A tela de login do PJe está diferente do esperado. O robô parou para não errar.");

  const beforeSubmit = s.errorText;
  const documentsBeforeSubmit = docs.count();
  if (!creds.certificateAuth) {
    await opts.onProgress?.("Enviando a autenticação configurada; valores de acesso ficam ocultos.");
    await page.fill("#username", onlyDigits(creds.document));
    await page.fill("#password", creds.password);
    await page.click("#kc-login");
  }

  await opts.onProgress?.("Aguardando a resposta do portal à autenticação.");
  // No certificado o erro já foi tratado acima; só o envio de CPF/senha precisa de uma resposta nova.
  if (!creds.certificateAuth) s = (await waitFor(read, (x) => (x.kind !== "LOGIN_FORM" && x.kind !== "UNKNOWN") || Boolean(freshError(x, beforeSubmit)), timeout, sleep)) ?? (await read());
  if (!s) return failWithLog("TIMEOUT", "O PJe demorou demais para responder ao login.", true);
  if (s.kind === "LOGIN_FORM") {
    const error = freshError(s, beforeSubmit);
    if (!error) {
      // Sem resposta nova: portal lento. Com página nova e sem mensagem: não dá para afirmar nem repetir a senha.
      if (docs.count() === documentsBeforeSubmit) return failWithLog("TIMEOUT", "O PJe demorou demais para responder ao login. O sistema tentará de novo.", true);
      return failUnknown("O PJe voltou à tela de login sem dizer o motivo. O robô parou para não repetir a senha; confira o acesso no portal.");
    }
    if (isServiceMessage(error)) return failWithLog("NETWORK", "O PJe informou instabilidade no portal. O sistema tentará de novo.", true);
    if (BLOCKED.test(error)) return failWithLog("ACCOUNT_BLOCKED", "O PJe informou bloqueio ou excesso de tentativas. O LegalOS parou para não agravar. Aguarde e confira o acesso direto no portal.", false);
    return failWithLog("BAD_CREDENTIALS", "O PJe recusou o CPF/CNPJ ou a senha. Corrija e tente de novo. O LegalOS não repete senha errada automaticamente.", false);
  }
  if (s.kind === "CAPTCHA") return failWithLog("NEEDS_PERSON", "O PJe pediu uma verificação de segurança (captcha). O LegalOS não resolve captcha: entre uma vez pelo navegador e tente de novo mais tarde.", false);
  if (s.kind === "OTP_SETUP") return failWithLog("OTP_NOT_CONFIGURED", "O PJe pediu para configurar o 2º fator (autenticador). Configure no portal e cadastre a chave aqui.", false);

  if (s.kind === "OTP") {
    if (!creds.otpSecret) return failWithLog("OTP_MISSING", "O PJe pediu o código do 2º fator, mas a chave dele não está cadastrada.", false);
    await opts.onProgress?.("PJe solicitou o autenticador; gerando o código temporário. O código não aparece no terminal.");
    const used = usedOtp;
    let step = totpStep(now());
    const msLeft = (step + 1) * TOTP_PERIOD * 1000 - now();
    if (msLeft < 6_000 || used.has(step)) {
      await sleep(msLeft + 1_500);
      step = totpStep(now());
    }
    used.add(step);
    await opts.onProgress?.("Enviando o código temporário de forma protegida.");
    const before = s.errorText;
    const documentsBefore = docs.count();
    await page.fill("input[name='otp'], input#otp", totpCode(creds.otpSecret, step));
    const submit = page.locator("#kc-login");
    if (await submit.count()) await submit.first().click();
    else await page.keyboard.press("Enter");
    await opts.onProgress?.("Código enviado; aguardando validação do portal.");
    // Após o código o SSO redireciona ao portal por páginas intermediárias: espera uma tela reconhecível.
    s = (await waitFor(read, (x) => (x.kind !== "OTP" && x.kind !== "UNKNOWN") || Boolean(freshError(x, before)), timeout, sleep)) ?? (await read());
    if (!s) return failWithLog("TIMEOUT", "O PJe demorou demais para responder ao código do 2º fator.", true);
    if (s.kind === "OTP") {
      const error = freshError(s, before);
      if (!error) {
        if (docs.count() === documentsBefore) return failWithLog("TIMEOUT", "O PJe demorou demais para responder ao código do 2º fator. O sistema tentará de novo.", true);
        return failUnknown("O PJe voltou a pedir o código do 2º fator sem dizer o motivo. O robô parou para não repetir o envio.");
      }
      if (isServiceMessage(error)) return failWithLog("NETWORK", "O PJe informou instabilidade no portal. O sistema tentará de novo.", true);
      return failWithLog("OTP_REJECTED", "O PJe recusou o código do 2º fator. Confira a chave cadastrada e o relógio do servidor.", false);
    }
    if (s.kind === "CAPTCHA") return failWithLog("NEEDS_PERSON", "O PJe pediu uma verificação de segurança (captcha). O LegalOS não resolve captcha.", false);
  }

  // Alguns TRTs (ex.: TRT2) devolvem a página de entrada do PJe depois do SSO, em vez da área logada.
  // Espera o redirecionamento; se não vier, entra uma vez pela PDPJ — a sessão nacional já está aberta, nada é digitado de novo.
  if (s.kind === "PJE_HOME") {
    await opts.onProgress?.("O PJe voltou à página de entrada depois da autenticação; aguardando a área logada.");
    let next = await waitFor(read, (x) => x.kind !== "PJE_HOME" && x.kind !== "UNKNOWN", slow ? 90_000 : Math.min(8_000, Math.floor(timeout / 4)), sleep);
    if (!next) {
      await opts.onProgress?.("Retomando a entrada pela PDPJ com a sessão nacional já aberta (sem digitar nada de novo).");
      await page.locator("#btnSsoPdpj").first().click({ timeout: 10_000 }).catch(() => undefined);
      next = await waitFor(read, (x) => (x.kind !== "PJE_HOME" && x.kind !== "UNKNOWN") || Boolean(x.errorText), timeout, sleep);
    }
    if (next) s = next;
    if (s.kind === "LOGIN_FORM" || s.kind === "OTP") {
      // Alguns graus (ex.: TRT3 2º grau) não aproveitam a sessão nacional e pedem a entrada de novo. Com certificado não há
      // senha para repetir: refaz a entrada UMA vez, assinando de novo e com um código novo do autenticador (nunca o mesmo).
      if (creds.certificateAuth && !opts.reauthenticated) {
        await opts.onProgress?.("O PJe pediu a autenticação de novo depois do login; refazendo a entrada uma vez com o certificado e um código novo (sem senha).", "WARN");
        return loginPje(page, target, creds, { ...opts, usedOtpSteps: usedOtp, reauthenticated: true });
      }
      return failUnknown("O PJe pediu a autenticação de novo depois do login, mesmo após uma nova entrada. O robô parou para não repetir credenciais; tente de novo mais tarde.");
    }
  }

  if (s.kind !== "APP") return failUnknown("Depois do login o PJe mostrou uma tela inesperada. O robô parou para não errar.");
  await page.waitForLoadState("load", { timeout: slow ? slowMs : 20_000 }).catch(() => undefined);
  const final = await sig();
  await opts.onProgress?.("Login confirmado pelo portal; área autenticada detectada.", "SUCCESS");
  return { ok: true, signature: final ?? { host: s.host, path: "", title: "", headings: [], fields: [], buttons: [] } };
  };

  try {
    const opened = await openPortal();
    if (opened) return opened;
    return await authenticate();
  } catch (e) {
    // Clique ou preenchimento que não respondeu, ou navegador que caiu no meio: falha passageira.
    const raw = e instanceof Error ? e.message : String(e);
    const net = chromiumNetError(raw);
    if (e instanceof Error && e.name === "TimeoutError") return failWithLog("TIMEOUT", "O PJe demorou demais para responder. O sistema tentará de novo.", true);
    if (net || /has been closed|context was destroyed|Target crashed/i.test(raw)) return failWithLog("NETWORK", "A conexão com o PJe caiu no meio do login. O sistema tentará de novo.", true, net ?? raw.split("\n")[0]!.slice(0, 160));
    throw e;
  } finally {
    docs.stop();
    try { page.off("requestfailed", onRequestFailed); } catch { /* já fechado */ }
  }
}
