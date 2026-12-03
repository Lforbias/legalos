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
  return {
    server: `${url.protocol}//${host}:${url.port}`,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    hostHint,
  };
}
