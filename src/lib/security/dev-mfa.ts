/**
 * Dispensa a EXIGÊNCIA de duas etapas só para testar no próprio computador.
 * Precisa de tudo ao mesmo tempo: chave ligada, `next dev` (nunca build de produção), APP_URL e banco locais.
 * Não altera o login de quem já tem duas etapas ativas.
 */
const local = (url: string | undefined) => { try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname); } catch { return false; } };

export function devSkipsMfa(env: Record<string, string | undefined> = process.env): boolean {
  return env.LEGALOS_DEV_SKIP_MFA === "1" && env.NODE_ENV === "development" && local(env.APP_URL) && local(env.DATABASE_URL);
}
