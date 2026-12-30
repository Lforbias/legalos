/**
 * Chave de IP para os limites da área pública.
 * Usa o ÚLTIMO valor de X-Forwarded-For (o que o proxy da frente escreveu: os anteriores o visitante pode inventar).
 * IPv6 é agrupado por /64: um só aparelho tem bilhões de endereços e furaria o limite trocando de um para outro.
 */
export function chaveIp(h: { get(nome: string): string | null }): string {
  const ip = h.get("x-forwarded-for")?.split(",").at(-1)?.trim() || h.get("x-real-ip")?.trim() || "local";
  if (!ip.includes(":") || ip.includes(".")) return ip.slice(0, 45);
  const [antes = "", depois] = ip.toLowerCase().split("::");
  const a = antes ? antes.split(":") : [];
  const d = depois ? depois.split(":") : [];
  const grupos = depois === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - d.length)).fill("0"), ...d];
  return `${grupos.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}
