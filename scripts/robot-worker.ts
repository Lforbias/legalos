import "./load-env";
import { chromium, type Browser } from "playwright-core";
import { pfxForTls } from "../src/lib/security/pfx";
import { parseProxyUrl, proxyAppliesTo } from "../src/lib/robots/proxy";
import { browserUserAgent } from "../src/lib/robots/user-agent";
import { drainQueueParallel, type RobotDeps } from "../src/server/robots/pje-runner";

/**
 * Worker do robô: fica de pé em um contêiner próprio (com Chromium) e olha a fila a cada ROBOT_POLL_MS. Roda até
 * ROBOT_CONCURRENCY trabalhos de navegador (login, importação) e ROBOT_HTTP_CONCURRENCY checagens leves (só HTTP, sessão
 * guardada) ao mesmo tempo, cada um em contexto isolado. A fila reveza entre escritórios e respeita um teto por tribunal.
 * ROBOT_ROLE=browser|http|all (padrão all) permite subir contêineres separados para cada tipo. O navegador só fica
 * aberto enquanto há trabalho (economiza memória no servidor).
 *   npx tsx scripts/robot-worker.ts          → loop contínuo
 *   npx tsx scripts/robot-worker.ts --once   → esvazia a fila e sai
 */
const POLL_MS = Math.max(3_000, Number(process.env.ROBOT_POLL_MS ?? 10_000));
const CONCURRENCY = Math.min(8, Math.max(1, Number(process.env.ROBOT_CONCURRENCY ?? 3) || 1));
const HTTP_CONCURRENCY = Math.min(40, Math.max(1, Number(process.env.ROBOT_HTTP_CONCURRENCY ?? 10) || 1));
const ROLE = (["browser", "http"] as const).find((r) => r === process.env.ROBOT_ROLE) ?? "all";
const once = process.argv.includes("--once");
let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { stopping = true; });

// Promessas (e não o navegador) para que duas faixas pedindo ao mesmo tempo não abram dois Chromium.
let browser: Promise<Browser> | null = null;
// Navegador à parte para tribunais com firewall rígido (TRF3/Akamai): headless novo e sem HTTP/2.
let strictBrowser: Promise<Browser> | null = null;
const BROWSER_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"];
// Proxy brasileiro só para o PJe (CloudFront/AWS WAF recusa datacenters). Validado na partida: erro de formato derruba o worker cedo.
const pjeProxy = parseProxyUrl(process.env.ROBOT_PJE_PROXY);
const deps: RobotDeps = {
  openPage: async (certificate, network) => {
    // Local/beta: ROBOT_HEADLESS=0 mostra a janela; ROBOT_CHROME_CHANNEL=chrome usa o Google Chrome instalado no Mac.
    const headless = process.env.ROBOT_HEADLESS !== "0";
    const channel = process.env.ROBOT_CHROME_CHANNEL;
    let active: Browser;
    if (network?.strictFirewall) {
      strictBrowser ??= chromium.launch({ headless, channel: channel || "chromium", args: [...BROWSER_ARGS, "--disable-http2"] });
      active = await strictBrowser;
    } else {
      browser ??= chromium.launch({ headless, ...(channel ? { channel } : {}), args: BROWSER_ARGS });
      active = await browser;
    }
    const clientCertificates = certificate ? certificate.origins.map((origin) => ({ origin, pfx: pfxForTls(certificate.pfx, certificate.passphrase), passphrase: certificate.passphrase })) : [];
    const proxy = network?.system === "pje" && proxyAppliesTo(network.targetKey) ? pjeProxy : null;
    // PJe: o CloudFront dos tribunais recusa o nome "HeadlessChrome"; o robô se apresenta como o Chrome comum que ele é.
    const userAgent = network?.system === "pje" ? browserUserAgent(active.version()) : undefined;
    const context = await active.newContext({ locale: "pt-BR", timezoneId: "America/Sao_Paulo", viewport: { width: 1280, height: 900 }, clientCertificates, ...(userAgent ? { userAgent } : {}), ...(proxy ? { proxy: { server: proxy.server, ...(proxy.username ? { username: proxy.username } : {}), ...(proxy.password ? { password: proxy.password } : {}) } } : {}) });
    // só o necessário para entrar: sem imagens, fontes ou mídia (menos memória e menos tráfego)
    await context.route("**/*", (route) => (["image", "font", "media"].includes(route.request().resourceType()) ? route.abort() : route.continue()));
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    return { page, close: () => context.close(), ...(proxy ? { proxyHint: proxy.hostHint } : {}) };
  },
};

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), msg, ...extra }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  log("robot.worker.start", { pollMs: POLL_MS, concurrency: CONCURRENCY, httpConcurrency: HTTP_CONCURRENCY, role: ROLE, once, pjeProxy: Boolean(pjeProxy) });
  while (!stopping) {
    try {
      const n = await drainQueueParallel(deps, CONCURRENCY, { pollMs: POLL_MS, shouldStop: () => stopping, httpConcurrency: HTTP_CONCURRENCY, role: ROLE });
      if (n) log("robot.worker.drained", { jobs: n });
    } catch (e) {
      log("robot.worker.error", { error: e instanceof Error ? e.message.slice(0, 200) : "erro" });
    } finally {
      for (const b of [browser, strictBrowser]) await b?.then((x) => x.close()).catch(() => undefined);
      browser = null;
      strictBrowser = null;
    }
    if (once) break;
    await sleep(POLL_MS);
  }
  log("robot.worker.stop");
  process.exit(0);
}
void main();
