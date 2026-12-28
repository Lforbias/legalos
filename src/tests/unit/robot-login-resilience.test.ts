import { afterAll, describe, expect, it, vi } from "vitest";
import { chromium, type Page, type Route } from "playwright-core";
import { loginPje } from "@/lib/robots/pje/login";
import { CertificateOpenError, createA1Signer, submitCertificateLogin } from "@/lib/robots/pje/pjeoffice";
import { getPjeTarget } from "@/lib/robots/pje/targets";
import { loginEprocTjmg } from "@/lib/robots/eproc/login";
import { clearStaticCache, serveFromStaticCache, STATIC_CACHE_TTL_MS, staticCacheStats } from "@/lib/robots/static-cache";

/** Falhas passageiras no login (rede, 429, 5xx, lentidão). Tudo interceptado: nada sai para a internet. */
const browser = await chromium.launch({ args: ["--no-sandbox"] }).catch(() => null);
afterAll(async () => { await browser?.close(); });

const SSO = "https://sso.cloud.pje.jus.br";
const target = getPjeTarget("trf1-1g")!;
const EPROC = "https://eproc1g.tjmg.jus.br/eproc";
const creds = { document: "12345678909", password: "segredo" };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 100)));
const doc = (body: string) => `<!doctype html><html><head><title>Entrar</title></head><body>${body}</body></html>`;
const banner = `<div class="alert-danger">Aviso: manutenção programada no sábado, acesso temporariamente limitado.</div>`;
const pjeForm = (extra = "") => doc(`${extra}<form method="post" action="${SSO}/auth"><input id="username" name="username"><input id="password" name="password" type="password"><input id="kc-login" type="submit" value="Entrar"></form>`);
const eprocForm = (extra = "") => doc(`${extra}<form id="frmLogin" method="post" action="index.php"><input id="txtUsuario" name="txtUsuario"><input id="pwdSenha" type="password"><button id="sbmEntrar">Entrar</button></form>`);

type Reply = { status?: number; body: string; delayMs?: number };
async function withPage(reply: (url: URL, method: string) => Reply, fn: (page: Page) => Promise<void>) {
  if (!browser) return;
  const context = await browser.newContext();
  await context.route("**/*", async (route: Route) => {
    const r = reply(new URL(route.request().url()), route.request().method());
    if (r.delayMs) await new Promise((resolve) => setTimeout(resolve, r.delayMs));
    await route.fulfill({ status: r.status ?? 200, contentType: "text/html; charset=utf-8", body: r.body }).catch(() => undefined);
  });
  try { const page = await context.newPage(); page.setDefaultTimeout(3_000); await fn(page); } finally { await context.close(); }
}
const pje = (page: Page) => loginPje(page, target, creds, { sleep, stepTimeoutMs: 2_000 });
const eproc = (page: Page) => loginEprocTjmg(page, creds, { sleep, stepTimeoutMs: 2_000, settleMs: 500 });
const toSso = (url: URL) => (url.origin === target.origin && url.pathname === target.loginPath ? { body: doc(`<script>location.replace("${SSO}/auth")</script>`) } : null);

describe.skipIf(!browser)("login: falha passageira nunca vira recusa", { timeout: 30_000 }, () => {
  it.each([429, 502, 503])("PJe: HTTP %i depois do envio é NETWORK repetível", async (status) => {
    await withPage((url, method) => toSso(url) ?? (method === "POST" ? { status, body: doc("<h1>Erro no servidor, tente depois</h1>") } : { body: pjeForm() }), async (page) => {
      expect(await pje(page)).toMatchObject({ ok: false, code: "NETWORK", retryable: true, detail: `HTTP ${status}` });
    });
  });

  it("PJe: página 502 com texto no endereço do PJe não conta como login", async () => {
    await withPage((url, method) => toSso(url) ?? (method === "POST" ? { body: doc(`<script>location.replace("${target.origin}/pje/home.seam")</script>`) } : url.origin === SSO ? { body: pjeForm() } : { status: 502, body: doc("<h1>502 Bad Gateway nginx</h1>") }), async (page) => {
      expect(await pje(page)).toMatchObject({ ok: false, code: "NETWORK", retryable: true });
    });
  });

  it("PJe: portal que não responde ao envio é TIMEOUT, mesmo com aviso antigo na tela", async () => {
    await withPage((url, method) => toSso(url) ?? (method === "POST" ? { body: pjeForm(), delayMs: 12_000 } : { body: pjeForm(banner) }), async (page) => {
      expect(await pje(page)).toMatchObject({ ok: false, code: "TIMEOUT", retryable: true });
    });
  });

  it("PJe: volta ao formulário sem mensagem não é 'senha errada' e não repete", async () => {
    await withPage((url) => toSso(url) ?? { body: pjeForm() }, async (page) => {
      expect(await pje(page)).toMatchObject({ ok: false, code: "UNKNOWN_PAGE", retryable: false });
    });
  });

  it.each([429, 500])("eproc: HTTP %i depois do envio é NETWORK repetível", async (status) => {
    await withPage((_url, method) => (method === "POST" ? { status, body: doc("<h1>Erro no servidor</h1>") } : { body: eprocForm() }), async (page) => {
      expect(await eproc(page)).toMatchObject({ ok: false, code: "NETWORK", retryable: true, detail: `HTTP ${status}` });
    });
  });

  it("eproc: 503 em controlador.php com link de sair não é área autenticada", async () => {
    await withPage((url, method) => (url.pathname.endsWith("controlador.php") ? { status: 503, body: doc(`<a href="controlador.php?acao=logout">Sair</a> Indisponível`) } : method === "POST" ? { body: doc(`<script>location.replace("${EPROC}/controlador.php")</script>`) } : { body: eprocForm() }), async (page) => {
      expect(await eproc(page)).toMatchObject({ ok: false, code: "NETWORK", retryable: true });
    });
  });

  it("eproc: aviso já visível antes do clique não vira recusa nem conta bloqueada", async () => {
    await withPage((_url, method) => (method === "POST" ? { body: eprocForm(), delayMs: 12_000 } : { body: eprocForm(banner) }), async (page) => {
      expect(await eproc(page)).toMatchObject({ ok: false, code: "TIMEOUT", retryable: true });
    });
  });
});

describe("certificado", () => {
  it("arquivo que não abre tem código próprio", () => {
    expect(() => createA1Signer(Buffer.from("lixo"), "x")).toThrow(CertificateOpenError);
  });

  it("403 de firewall não é certificado recusado", async () => {
    const page = {
      url: () => `${SSO}/auth`,
      locator: () => ({ first: () => ({ getAttribute: async () => "autenticar('c', '0.1')" }) }),
      context: () => ({ request: { post: async () => ({ status: () => 403, headers: () => ({}), text: async () => "<HTML>Request blocked</HTML>" }) } }),
    };
    expect(await submitCertificateLogin(page as never, { sign: () => "a", certChain: () => "b" })).toMatchObject({ ok: false, reason: "CALLBACK_FAILED" });
  });
});

describe("cache dos arquivos fixos", () => {
  const fake = (type: string, fetch = async () => ({ status: () => 200, headers: () => ({ "content-type": type }), body: async () => Buffer.from("x") })) => {
    const route = { request: () => ({ url: () => "https://x/a.js", resourceType: () => "script" }), fetch: vi.fn(fetch), fulfill: vi.fn(async () => undefined), continue: vi.fn(async () => undefined) };
    return route;
  };

  it("não guarda página HTML no lugar do script, expira e não estoura em erro", async () => {
    clearStaticCache();
    await serveFromStaticCache(fake("text/html") as never);
    expect(staticCacheStats().entries).toBe(0);
    await serveFromStaticCache(fake("application/javascript") as never);
    const cached = fake("application/javascript");
    await serveFromStaticCache(cached as never);
    expect(cached.fetch).not.toHaveBeenCalled();
    vi.useFakeTimers({ now: Date.now() + STATIC_CACHE_TTL_MS + 1 });
    const expired = fake("application/javascript", async () => { throw new Error("net::ERR_CONNECTION_RESET"); });
    await serveFromStaticCache(expired as never);
    vi.useRealTimers();
    expect(expired.fetch).toHaveBeenCalled();
    expect(expired.continue).toHaveBeenCalled();
    expect(staticCacheStats()).toEqual({ entries: 0, bytes: 0 });
  });
});
