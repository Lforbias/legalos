import { afterAll, describe, expect, it } from "vitest";
import { chromium, type BrowserContext, type Page, type Route } from "playwright-core";
import { detectState, loginPje, type PjeCredentials } from "@/lib/robots/pje/login";
import { pageSerializable } from "@/lib/robots/pje/signature";
import { getPjeTarget } from "@/lib/robots/pje/targets";
import { base32Encode, totpCode, totpStep, verifyTotp } from "@/lib/security/totp";

/**
 * Testa o robô de login contra uma réplica do fluxo do SSO (Keycloak) montada com interceptação de rede: nada sai para a
 * internet. Precisa do Chromium do Playwright; sem ele o teste é pulado (rodamos no CI de E2E e no ambiente com navegador).
 */
const SSO = "https://sso.cloud.pje.jus.br";
const SECRET = base32Encode(Buffer.from("12345678901234567890"));
const T0 = Date.UTC(2027, 0, 1, 12, 0, 5); // 5 s depois do início de uma janela de 30 s

const browser = await chromium.launch({ args: ["--no-sandbox"] }).catch(() => null);
afterAll(async () => { await browser?.close(); });

type Scenario = { password: string; otp?: boolean; block?: boolean; captcha?: boolean; certificate?: boolean; pdpjHome?: boolean; geoBlock?: boolean; blankAfterLogin?: boolean; homeAfterLogin?: boolean; wafChallenge?: boolean; dropConnection?: boolean; reauthOnce?: boolean; reauthAlways?: boolean; homeAfterCertificate?: boolean };
const page = (body: string) => `<!doctype html><html><head><title>Entrar</title></head><body>${body}</body></html>`;
const loginPage = (err = "", certificate = false) => page(`<h1>Acesse sua conta</h1>${err ? `<span id="input-error" class="kc-feedback-text">${err}</span>` : ""}<form id="loginForm" method="post" action="${SSO}/auth/realms/pje/login-actions/authenticate?step=login"><input id="username" name="username" type="text"><input id="password" name="password" type="password"><input id="kc-login" type="submit" value="Entrar"></form>${certificate ? `<a href="${SSO}/certificate">Seu certificado digital</a>` : ""}`);
const otpPage = (err = "") => page(`<h1>Código de verificação</h1>${err ? `<span class="kc-feedback-text">${err}</span>` : ""}<form method="post" action="${SSO}/auth/realms/pje/login-actions/authenticate?step=otp"><input id="otp" name="otp" type="text"><input id="kc-login" type="submit" value="Entrar"></form>`);

async function withFixture<T>(sc: Scenario, fn: (page: Page, log: { posts: string[] }) => Promise<T>, portalTarget = target): Promise<T> {
  const ctx: BrowserContext = await browser!.newContext();
  const log = { posts: [] as string[] };
  let ssoAuthed = false;
  let otpOk = 0;
  await ctx.route("**/*", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const html = (body: string) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
    // redirecionamento por página (o Chromium não passa 302 fabricado pela interceptação de novo; assim cada destino também é interceptado)
    const redirect = (to: string) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><title>Redirecionando</title><script>location.replace(${JSON.stringify(to)})</script>` });
    const appOrigin = portalTarget.origin;
    if (sc.dropConnection && url.origin === appOrigin) return route.abort("connectionreset");
    if (sc.geoBlock && url.origin === appOrigin) return route.fulfill({ status: 403, contentType: "text/html", body: "" });
    if (sc.wafChallenge && url.origin === appOrigin && url.pathname === portalTarget.loginPath && !url.searchParams.has("ok")) return route.fulfill({ status: 403, contentType: "text/html", body: `<!doctype html><title>Verificando</title><script>setTimeout(() => location.replace(${JSON.stringify(`${portalTarget.origin}${portalTarget.loginPath}?ok=1`)}), 300)</script>` });
    if (sc.blankAfterLogin && url.origin === appOrigin && url.pathname !== portalTarget.loginPath) return html("<!doctype html><title></title><body></body>");
    if (url.origin === appOrigin && url.pathname === portalTarget.loginPath) {
      if (sc.pdpjHome) return html(page(`<h1>Processo Judicial Eletrônico</h1><button id="btnSsoPdpj" onclick="location.href='${SSO}/auth/realms/pje/protocol/openid-connect/auth?client_id=${portalTarget.clientId}'">Entrar com PDPJ</button>`));
      return redirect(`${SSO}/auth/realms/pje/protocol/openid-connect/auth?client_id=${portalTarget.clientId}`);
    }
    if (url.origin === appOrigin) return html(page("<h1>Painel do usuário</h1>"));
    if (url.origin !== SSO) return route.abort();
    if (url.pathname === "/certificate" && sc.homeAfterCertificate) {
      ssoAuthed = true;
      return redirect(`${appOrigin}${portalTarget.loginPath}`);
    }
    if (url.pathname === "/certificate") return sc.otp ? html(otpPage()) : redirect(`${appOrigin}/pje/home.seam`);
    if (req.method() === "GET" && ssoAuthed && url.pathname.endsWith("/openid-connect/auth")) return redirect(`${appOrigin}/pje/home.seam`);
    if (req.method() === "GET") return html(sc.captcha ? page(`<h1>Verificação</h1><div class="g-recaptcha" data-sitekey="x" style="width:300px;height:80px">captcha</div>`) : loginPage("", Boolean(sc.certificate)));
    const form = new URLSearchParams(req.postData() ?? "");
    log.posts.push(url.searchParams.get("step") ?? "?");
    if (url.searchParams.get("step") === "otp") {
      if (verifyTotp(SECRET, form.get("otp") ?? "", clock.now) === null) return html(otpPage("Código inválido."));
      otpOk += 1;
      ssoAuthed = !(sc.reauthAlways || (sc.reauthOnce && otpOk === 1));
      return redirect(sc.homeAfterLogin ? `${appOrigin}${portalTarget.loginPath}` : `${appOrigin}/pje/home.seam`);
    }
    if (sc.block) return html(loginPage("Conta temporariamente bloqueada por excesso de tentativas."));
    if (form.get("password") !== sc.password) return html(loginPage("Usuário ou senha inválidos."));
    return sc.otp ? html(otpPage()) : redirect(`${appOrigin}/pje/home.seam`);
  });
  const p = await ctx.newPage();
  try {
    return await fn(p, log);
  } finally {
    await ctx.close();
  }
}

const clock = { now: T0 };
const sleep = async (ms: number) => { if (ms >= 1000) clock.now += ms; else await new Promise((r) => setTimeout(r, ms)); };
const target = getPjeTarget("trf1-1g")!;
const creds = (over: Partial<PjeCredentials> = {}): PjeCredentials => ({ document: "123.456.789-09", password: "segredo", otpSecret: null, ...over });
const run = (p: Page, c: PjeCredentials, steps = new Set<number>(), portalTarget = target) => { clock.now = T0; return loginPje(p, portalTarget, c, { names: ["Talita"], usedOtpSteps: steps, now: () => clock.now, sleep, stepTimeoutMs: 8_000 }); };

describe.skipIf(!browser)("robô de login do PJe (réplica do SSO)", () => {
  it("classifica a tela dentro do Chromium sem depender do runtime Node", async () => {
    await withFixture({ password: "segredo" }, async (p) => {
      await p.goto(getPjeTarget("trf1-1g")!.origin + getPjeTarget("trf1-1g")!.loginPath, { waitUntil: "domcontentloaded" });
      const r = await p.evaluate(pageSerializable(detectState), { ssoHost: new URL(SSO).host, appHost: new URL(target.origin).host });
      expect(r.kind).toBe("LOGIN_FORM");
    });
  });

  it("entra com CPF e senha", async () => {
    await withFixture({ password: "segredo" }, async (p) => {
      const r = await run(p, creds());
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.signature.host).toBe("pje1g.trf1.jus.br");
    });
  });

  it("entra com certificado e envia o TOTP sem mandar CPF ou senha", async () => {
    await withFixture({ password: "", otp: true, certificate: true }, async (p, log) => {
      const r = await run(p, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }));
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual(["otp"]);
    });
  });

  it("emite etapas legíveis no terminal sem revelar credenciais nem o TOTP", async () => {
    await withFixture({ password: "", otp: true, certificate: true }, async (p) => {
      const events: string[] = [];
      const r = await loginPje(p, target, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }), {
        names: ["Talita"],
        now: () => T0,
        sleep,
        stepTimeoutMs: 8_000,
        onProgress: (message) => { events.push(message); },
      });
      expect(r.ok).toBe(true);
      expect(events).toContain("Selecionando a opção de entrada por certificado digital.");
      expect(events.some((message) => message.includes("gerando o código temporário"))).toBe(true);
      expect(events.at(-1)).toContain("Login confirmado pelo portal");
      expect(events.join(" ")).not.toContain(totpCode(SECRET, totpStep(T0)));
      expect(events.join(" ")).not.toContain(SECRET);
    });
  });

  it("abre o PDPJ a partir da página oficial do TRT antes de validar certificado e TOTP", async () => {
    const trt2 = getPjeTarget("trt2-1g")!;
    await withFixture({ password: "", otp: true, certificate: true, pdpjHome: true }, async (p, log) => {
      const r = await run(p, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }), new Set(), trt2);
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual(["otp"]);
    }, trt2);
  });

  it("TRT2: depois do código volta à página de entrada; entra pela PDPJ com a sessão já aberta, sem repetir credenciais", async () => {
    const trt2 = getPjeTarget("trt2-1g")!;
    await withFixture({ password: "", otp: true, certificate: true, pdpjHome: true, homeAfterLogin: true }, async (p, log) => {
      const events: string[] = [];
      clock.now = T0;
      const r = await loginPje(p, trt2, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }), { names: ["Talita"], usedOtpSteps: new Set(), now: () => clock.now, sleep, stepTimeoutMs: 8_000, onProgress: (m) => { events.push(m); } });
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual(["otp"]);
      expect(events.some((m) => m.includes("voltou à página de entrada"))).toBe(true);
      expect(events.at(-1)).toContain("Login confirmado pelo portal");
    }, trt2);
  });

  it("certificado sem pedir o autenticador e volta à página de entrada: entra pela PDPJ com a sessão aberta", { timeout: 30_000 }, async () => {
    const trt2 = getPjeTarget("trt2-1g")!;
    await withFixture({ password: "", certificate: true, pdpjHome: true, homeAfterCertificate: true }, async (p, log) => {
      const events: string[] = [];
      clock.now = T0;
      const r = await loginPje(p, trt2, creds({ document: "", password: "", certificateAuth: true }), { names: ["Fulana"], now: () => clock.now, sleep, stepTimeoutMs: 8_000, onProgress: (m) => { events.push(m); } });
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual([]);
      expect(events.some((m) => m.includes("voltou à página de entrada"))).toBe(true);
    }, trt2);
  });

  it("tela de login que não carrega registra onde parou, sem dados pessoais", { timeout: 45_000 }, async () => {
    const ctx = await browser!.newContext();
    await ctx.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: page("<p>Aguarde Fulana 12345678909</p>") }));
    // página pública fora do PJe e do SSO reconhecido: a tela fica "desconhecida" até o tempo acabar
    await ctx.route(`${target.origin}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><script>location.replace("https://outro.invalid/espera?token=abc")</script>` }));
    try {
      const events: string[] = [];
      const r = await loginPje(await ctx.newPage(), target, creds(), { names: ["Fulana"], sleep: () => new Promise((done) => setTimeout(done, 100)), onProgress: (m) => { events.push(m); } });
      expect(r).toMatchObject({ ok: false, code: "TIMEOUT", retryable: true });
      expect(events.some((m) => m.includes("outro.invalid/espera"))).toBe(true);
      expect(events.join(" ")).not.toMatch(/Fulana|12345678909|token=abc/);
    } finally {
      await ctx.close();
    }
  });

  it("TRT3 2º grau: o PJe pede a entrada de novo; refaz UMA vez com certificado e um código novo", { timeout: 30_000 }, async () => {
    const trt = getPjeTarget("trt2-1g")!;
    await withFixture({ password: "", otp: true, certificate: true, pdpjHome: true, homeAfterLogin: true, reauthOnce: true }, async (p, log) => {
      const events: string[] = [];
      const steps = new Set<number>();
      clock.now = T0;
      const r = await loginPje(p, trt, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }), { names: ["Talita"], usedOtpSteps: steps, now: () => clock.now, sleep, stepTimeoutMs: 8_000, onProgress: (m) => { events.push(m); } });
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual(["otp", "otp"]);
      expect(steps.size).toBe(2);
      expect(events.some((m) => m.includes("refazendo a entrada uma vez"))).toBe(true);
    }, trt);
  });

  it("se o PJe pedir a entrada de novo mesmo depois de refazer, para (não fica repetindo)", { timeout: 30_000 }, async () => {
    const trt = getPjeTarget("trt2-1g")!;
    await withFixture({ password: "", otp: true, certificate: true, pdpjHome: true, homeAfterLogin: true, reauthAlways: true }, async (p, log) => {
      clock.now = T0;
      const r = await loginPje(p, trt, creds({ document: "", password: "", otpSecret: SECRET, certificateAuth: true }), { names: ["Talita"], usedOtpSteps: new Set(), now: () => clock.now, sleep, stepTimeoutMs: 8_000 });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/mesmo após uma nova entrada/);
      expect(log.posts).toEqual(["otp", "otp"]);
    }, trt);
  });

  it("conexão derrubada pelo firewall (Akamai) explica o bloqueio e mostra o código de rede", async () => {
    await withFixture({ password: "segredo", dropConnection: true }, async (p) => {
      const r = await run(p, creds({ certificateAuth: true }));
      expect(r).toMatchObject({ ok: false, code: "NETWORK" });
      if (!r.ok) {
        expect(r.message).toMatch(/derrubou a conexão/);
        expect(r.detail).toMatch(/ERR_CONNECTION_RESET/);
      }
    });
  });

  it("bloqueio 403 do portal não vira login: espera o desafio e registra o diagnóstico", { timeout: 25_000 }, async () => {
    await withFixture({ password: "segredo", geoBlock: true }, async (p) => {
      const r = await run(p, creds({ certificateAuth: true }));
      expect(r).toMatchObject({ ok: false, code: "NETWORK" });
      if (!r.ok) {
        expect(r.message).toMatch(/HTTP 403/);
        expect(r.detail).toMatch(/página vazia/);
      }
    });
  });

  it("403 com desafio automático do firewall: o navegador resolve e o login segue", { timeout: 25_000 }, async () => {
    await withFixture({ password: "segredo", wafChallenge: true }, async (p) => {
      const r = await run(p, creds());
      expect(r.ok).toBe(true);
    });
  });

  it("página vazia no endereço do PJe não conta como área autenticada", { timeout: 25_000 }, async () => {
    await withFixture({ password: "segredo", blankAfterLogin: true }, async (p) => {
      const r = await run(p, creds());
      expect(r.ok).toBe(false);
    });
  });

  it("senha errada: para na primeira tentativa, sem repetir", async () => {
    await withFixture({ password: "outra" }, async (p, log) => {
      const r = await run(p, creds());
      expect(r).toMatchObject({ ok: false, code: "BAD_CREDENTIALS", retryable: false });
      expect(log.posts).toEqual(["login"]);
    });
  });

  it("conta bloqueada: para e avisa", async () => {
    await withFixture({ password: "segredo", block: true }, async (p) => {
      expect(await run(p, creds())).toMatchObject({ ok: false, code: "ACCOUNT_BLOCKED", retryable: false });
    });
  });

  it("captcha: não resolve, pede a pessoa", async () => {
    await withFixture({ password: "segredo", captcha: true }, async (p, log) => {
      expect(await run(p, creds())).toMatchObject({ ok: false, code: "NEEDS_PERSON", retryable: false });
      expect(log.posts).toEqual([]);
    });
  });

  it("2º fator: calcula o código e entra", async () => {
    await withFixture({ password: "segredo", otp: true }, async (p, log) => {
      const steps = new Set<number>();
      const r = await run(p, creds({ otpSecret: SECRET }), steps);
      expect(r.ok).toBe(true);
      expect(log.posts).toEqual(["login", "otp"]);
      expect(steps.has(totpStep(T0))).toBe(true);
    });
  });

  it("2º fator pedido sem chave cadastrada", async () => {
    await withFixture({ password: "segredo", otp: true }, async (p) => {
      expect(await run(p, creds())).toMatchObject({ ok: false, code: "OTP_MISSING" });
    });
  });

  it("2º fator com chave errada é recusado (uma só tentativa)", async () => {
    await withFixture({ password: "segredo", otp: true }, async (p, log) => {
      const r = await run(p, creds({ otpSecret: base32Encode(Buffer.from("outra-chave-qualquer!")) }));
      expect(r).toMatchObject({ ok: false, code: "OTP_REJECTED" });
      expect(log.posts).toEqual(["login", "otp"]);
    });
  });

  it("não reaproveita o mesmo passo do código: espera a janela seguinte", async () => {
    await withFixture({ password: "segredo", otp: true }, async (p) => {
      const steps = new Set<number>([totpStep(T0)]);
      const r = await run(p, creds({ otpSecret: SECRET }), steps);
      expect(r.ok).toBe(true);
      expect(steps.has(totpStep(T0) + 1)).toBe(true);
      expect(totpCode(SECRET, totpStep(T0))).not.toBe(totpCode(SECRET, totpStep(T0) + 1));
    });
  });

  it("assinatura de diagnóstico não carrega CPF nem nome", async () => {
    await withFixture({ password: "outra" }, async (p) => {
      const r = await run(p, creds({ document: "123.456.789-09" }));
      expect(JSON.stringify(r)).not.toMatch(/123\.?456\.?789|Talita/i);
    });
  });
});
