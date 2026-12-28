/**
 * Proxy de saída do robô. Alguns tribunais (PJe atrás do CloudFront/AWS WAF) recusam acessos vindos de datacenters,
 * como o servidor do LegalOS. Com `ROBOT_PJE_PROXY` o navegador isolado do PJe sai por um proxy brasileiro.
 *
 * Formato: `http://usuario:senha@host:porta` (também `https://`). O Chromium não aceita SOCKS5 com usuário e senha.
 * O endereço nunca aparece em logs nem no terminal do card; só o host, mascarado, para diagnóstico.
 */
export type RobotProxy = { server: string; username?: string; password?: string; hostHint: string };

export function parseProxyUrl(raw: string | undefined | null): RobotProxy | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("ROBOT_PJE_PROXY inválido: use http://usuario:senha@host:porta.");
  }
  if (!["http:", "https:", "socks5:"].includes(url.protocol)) throw new Error("ROBOT_PJE_PROXY inválido: o protocolo precisa ser http, https ou socks5.");
  if (!url.hostname || !url.port) throw new Error("ROBOT_PJE_PROXY inválido: informe host e porta.");
  if (url.protocol === "socks5:" && (url.username || url.password)) throw new Error("ROBOT_PJE_PROXY inválido: o Chromium não aceita SOCKS5 com usuário e senha; use http://.");
  const host = url.hostname;
  const hostHint = host.length <= 6 ? "•••" : `${host.slice(0, 3)}•••${host.slice(-3)}`;
  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    throw new Error("ROBOT_PJE_PROXY inválido: usuário ou senha com % solto; escreva %25 no lugar.");
  }
  return {
    server: `${url.protocol}//${host}:${url.port}`,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    hostHint,
  };
}

/** Igual a `parseProxyUrl`, sem lançar: quem usa decide o que fazer (o worker não pode cair por causa do proxy). */
export function readProxyUrl(raw: string | undefined | null): { proxy: RobotProxy | null; error: string | null } {
  try {
    return { proxy: parseProxyUrl(raw), error: null };
  } catch (e) {
    return { proxy: null, error: e instanceof Error ? e.message : "ROBOT_PJE_PROXY inválido." };
  }
}

/**
 * O proxy vale para este tribunal? Com `ROBOT_PJE_PROXY_TARGETS` (chaves separadas por vírgula, ex.: `trt2-1g,trt15-1g`)
 * só os tribunais listados saem pelo proxy — o tráfego pago fica só onde o firewall exige. Sem a variável, vale para todos.
 */
export function proxyAppliesTo(targetKey: string | undefined | null, raw: string | undefined | null = process.env.ROBOT_PJE_PROXY_TARGETS): boolean {
  const list = (raw ?? "").split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return true;
  return Boolean(targetKey && list.includes(targetKey.toLowerCase()));
}

/** Endereço do SSO nacional do PJe (o mesmo de `PJE_SSO_ORIGIN`). */
const PJE_SSO_HOST = "sso.cloud.pje.jus.br";

/**
 * Endereços que NÃO passam pelo proxy (lista no formato `bypass` do Chromium/Playwright).
 * Padrão: o SSO nacional do PJe vai direto pelo servidor. Ele aceita o servidor e recusa alguns IPs de proxy,
 * enquanto tribunais como o TRT2 fazem o contrário. Também economiza tráfego pago.
 * `ROBOT_PJE_PROXY_BYPASS=none` manda tudo pelo proxy; outro valor substitui a lista.
 */
export function proxyBypass(raw: string | undefined | null = process.env.ROBOT_PJE_PROXY_BYPASS): string | undefined {
  const value = raw?.trim();
  if (!value) return PJE_SSO_HOST;
  if (value.toLowerCase() === "none") return undefined;
  return value
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
    .join(",") || undefined;
}

/**
 * Espera máxima de CADA etapa quando o robô sai pelo proxy (saída lenta). O proxy pode levar minutos para entregar
 * uma página; o robô espera o tempo que for preciso. O teto (padrão 20 min por etapa, `ROBOT_PJE_SLOW_STEP_MIN`)
 * só existe para o robô não ficar preso para sempre se o tribunal cair no meio.
 */
export function slowStepTimeoutMs(raw: string | undefined | null = process.env.ROBOT_PJE_SLOW_STEP_MIN): number {
  const min = Number(raw ?? 20);
  return Math.round((Number.isFinite(min) && min > 0 ? Math.min(min, 120) : 20) * 60_000);
}
