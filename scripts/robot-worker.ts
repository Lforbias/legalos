import "./load-env";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";
import { pfxForTls } from "../src/lib/security/pfx";
import { readProxyUrl, proxyAppliesTo, proxyBypass, slowStepTimeoutMs } from "../src/lib/robots/proxy";
import { isCacheable, serveFromStaticCache } from "../src/lib/robots/static-cache";
import { browserUserAgent } from "../src/lib/robots/user-agent";
import { beatRobotHeartbeat, drainQueueParallel, requeueActiveJobs, type RobotDeps } from "../src/server/robots/pje-runner";
import { withJobRun } from "../src/server/job-runs";
import { runDjenAll } from "../src/server/services/djen.service";
import { runEsajAll } from "../src/server/robots/esaj-sync";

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
// Publicações do DJEN por OAB a cada DJEN_SYNC_INTERVAL_MIN (padrão 30; 0 desliga). Roda ao lado da fila do robô, sem
// navegador; no contêiner só de navegador (ROBOT_ROLE=browser) fica desligado.
const DJEN_INTERVAL_MS = Math.max(0, Number(process.env.DJEN_SYNC_INTERVAL_MIN ?? 30) || 0) * 60_000;
const ESAJ_INTERVAL_MS = Math.max(0, Number(process.env.ESAJ_SYNC_INTERVAL_MIN ?? 360) || 0) * 60_000;
const ESAJ_PAUSE_MS = Math.max(500, Number(process.env.ESAJ_PAUSE_MS ?? 1500) || 1500);
// Prazo para os trabalhos terminarem no desligamento; menor que o stop_grace_period do docker-compose.
const STOP_GRACE_MS = Math.max(1_000, Number(process.env.ROBOT_STOP_GRACE_MS ?? 20_000) || 20_000);
let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => {
  if (stopping) return;
  stopping = true;
  // O que não terminar a tempo volta para a fila antes de o contêiner ser derrubado (deploy).
  setTimeout(() => {
    requeueActiveJobs()
      .then((jobs) => console.log(JSON.stringify({ ts: new Date().toISOString(), msg: "robot.worker.requeued", jobs })))
      .catch(() => undefined)
      .finally(() => process.exit(0));
  }, STOP_GRACE_MS);
});

// Promessas (e não o navegador) para que duas faixas pedindo ao mesmo tempo não abram dois Chromium.
let browser: Promise<Browser> | null = null;
// Navegador à parte para tribunais com firewall rígido (TRF3/Akamai): headless novo e sem HTTP/2.
let strictBrowser: Promise<Browser> | null = null;
const BROWSER_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"];
// Proxy brasileiro só para o PJe (CloudFront/AWS WAF recusa datacenters). Erro de formato não derruba o worker (eproc, DJEN e
// o resto seguem); só os trabalhos que sairiam pelo proxy falham, com o motivo na tela.
const { proxy: pjeProxy, error: pjeProxyError } = readProxyUrl(process.env.ROBOT_PJE_PROXY);

/** Abre o Chromium e zera a referência se ele não abrir ou cair, para o próximo trabalho abrir outro. */
function launch(options: Parameters<typeof chromium.launch>[0], forget: () => void): Promise<Browser> {
  // o Playwright fecharia o navegador no SIGTERM, matando os trabalhos em andamento antes do prazo
  const opened = chromium.launch({ ...options, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false });
  opened.then((b) => b.on("disconnected", forget), forget);
  return opened;
}
// O SSO nacional do PJe vai direto pelo servidor (aceita o servidor e recusa alguns IPs de proxy). Ver proxyBypass.
const pjeProxyBypass = proxyBypass();
const deps: RobotDeps = {
  shouldStop: () => stopping,
  openPage: async (certificate, network) => {
    // Local/beta: ROBOT_HEADLESS=0 mostra a janela; ROBOT_CHROME_CHANNEL=chrome usa o Google Chrome instalado no Mac.
    const headless = process.env.ROBOT_HEADLESS !== "0";
    const channel = process.env.ROBOT_CHROME_CHANNEL;
    let active: Browser;
    if (network?.strictFirewall) {
      strictBrowser ??= launch({ headless, channel: channel || "chromium", args: [...BROWSER_ARGS, "--disable-http2"] }, () => { strictBrowser = null; });
      active = await strictBrowser;
    } else {
      browser ??= launch({ headless, ...(channel ? { channel } : {}), args: BROWSER_ARGS }, () => { browser = null; });
      active = await browser;
    }
    const clientCertificates = certificate ? certificate.origins.map((origin) => ({ origin, pfx: pfxForTls(certificate.pfx, certificate.passphrase), passphrase: certificate.passphrase })) : [];
    if (pjeProxyError && network?.system === "pje" && !network.direct && proxyAppliesTo(network.targetKey)) throw new Error(pjeProxyError);
    const proxy = network?.system === "pje" && !network.direct && proxyAppliesTo(network.targetKey) ? pjeProxy : null;
    // PJe: o CloudFront dos tribunais recusa o nome "HeadlessChrome"; o robô se apresenta como o Chrome comum que ele é.
    const userAgent = network?.system === "pje" ? browserUserAgent(active.version()) : undefined;
    const context = await active.newContext({ locale: "pt-BR", timezoneId: "America/Sao_Paulo", viewport: { width: 1280, height: 900 }, clientCertificates, ...(userAgent ? { userAgent } : {}), ...(proxy ? { proxy: { server: proxy.server, ...(pjeProxyBypass ? { bypass: pjeProxyBypass } : {}), ...(proxy.username ? { username: proxy.username } : {}), ...(proxy.password ? { password: proxy.password } : {}) } } : {}) });
    // só o necessário para entrar: sem imagens, fontes ou mídia (menos memória e menos tráfego)
    await context.route("**/*", (route) => {
      const req = route.request();
      if (["image", "font", "media"].includes(req.resourceType())) return route.abort();
      // Pelo proxy lento, scripts e estilos do tribunal saem da memória do worker depois do primeiro login.
      if (proxy && isCacheable(req.method(), req.resourceType())) return serveFromStaticCache(route);
      return route.continue();
    });
    const page = await context.newPage();
    // Pelo proxy (lento) cliques e navegações esperam o quanto for preciso; direto, 30 s bastam.
    page.setDefaultTimeout(proxy ? slowStepTimeoutMs() : 30_000);
    if (proxy) page.setDefaultNavigationTimeout(slowStepTimeoutMs());
    return { page, close: () => context.close(), ...(proxy ? { proxyHint: proxy.hostHint } : {}) };
  },
};

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ ts: new Date().toISOString(), msg, ...extra }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Laço do DJEN: a cada minuto pega só as OABs vencidas (vários workers não repetem; a trava por OAB cobre a corrida). */
async function djenLoop() {
  if (!DJEN_INTERVAL_MS || ROLE === "browser" || once) return;
  while (!stopping) {
    try {
      const r = await withJobRun("djen", "CRON", () => runDjenAll({ dueBefore: new Date(Date.now() - DJEN_INTERVAL_MS + 60_000) }));
      if (r.total) log("robot.djen.run", r);
    } catch (e) {
      log("robot.djen.error", { error: e instanceof Error ? e.message.slice(0, 200) : "erro" });
    }
    await sleep(60_000);
  }
}

/** Laço do e-SAJ (TJSP, consulta pública): a cada 10 min lê os processos vencidos, um por vez e com pausa; para se o tribunal recusar. */
async function esajLoop() {
  if (!ESAJ_INTERVAL_MS || ROLE === "browser" || once) return;
  let backoff = 0;
  while (!stopping) {
    try {
      const r = await withJobRun("esaj", "CRON", () => runEsajAll({ dueBefore: new Date(Date.now() - ESAJ_INTERVAL_MS), pauseMs: ESAJ_PAUSE_MS, deadline: Date.now() + 9 * 60_000 }));
      if (r.processes) log("robot.esaj.run", r);
      backoff = r.blocked ? Math.min(backoff ? backoff * 2 : 30, 240) : 0;
    } catch (e) {
      log("robot.esaj.error", { error: e instanceof Error ? e.message.slice(0, 200) : "erro" });
    }
    await sleep((backoff || 10) * 60_000);
  }
}

/** Sinal de vida: se parar, o sistema avisa que o robô está parado. */
const beat = () => beatRobotHeartbeat().catch((e) => log("robot.heartbeat.error", { error: e instanceof Error ? e.message.slice(0, 200) : "erro" }));

/** Anexos temporários de um processo que caiu no meio (o `finally` não rodou): apaga o que tem mais de 3 horas. */
async function sweepTempFiles() {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    if (!/^legalos-(eproc|pje)-/.test(name)) continue;
    const dir = path.join(tmpdir(), name);
    const info = await stat(dir).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 3 * 3600_000) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function main() {
  await beat();
  await sweepTempFiles();
  setInterval(() => { void beat(); }, 60_000).unref();
  if (pjeProxyError) log("robot.proxy.invalid", { error: pjeProxyError });
  void djenLoop();
  void esajLoop();
  log("robot.worker.start", { djenIntervalMin: DJEN_INTERVAL_MS / 60_000, esajIntervalMin: ESAJ_INTERVAL_MS / 60_000, pollMs: POLL_MS, concurrency: CONCURRENCY, httpConcurrency: HTTP_CONCURRENCY, role: ROLE, once, pjeProxy: Boolean(pjeProxy) });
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
