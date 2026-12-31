/**
 * Senha vazada (Have I Been Pwned, "Pwned Passwords"), por k-anonimato: só os 5 primeiros caracteres do
 * SHA-1 saem do servidor; a comparação do restante é feita aqui. Serviço fora do ar nunca bloqueia ninguém.
 */
import { createHash } from "node:crypto";
import { logger } from "@/lib/logging/logger";
import { ValidationError } from "@/lib/permissions/check";

const RANGE_URL = "https://api.pwnedpasswords.com/range/";
const TIMEOUT_MS = 2500;

/** Sem `fetcher` explícito, fica desligado nos testes (nada de rede) e com PWNED_PASSWORDS_CHECK=0. */
export async function isPasswordPwned(password: string, fetcher?: typeof fetch): Promise<boolean> {
  if (!fetcher && (process.env.VITEST || process.env.NODE_ENV === "test" || process.env.PWNED_PASSWORDS_CHECK === "0")) return false;
  const hash = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const suffix = hash.slice(5);
  try {
    const res = await (fetcher ?? fetch)(`${RANGE_URL}${hash.slice(0, 5)}`, { headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // linhas "SUFIXO:vezes"; as de preenchimento vêm com 0
    return (await res.text()).split("\n").some((line) => {
      const [s, n] = line.trim().split(":");
      return s === suffix && Number(n) > 0;
    });
  } catch (e) {
    logger.warn("pwned.check_failed", { error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

export const PWNED_MESSAGE = "Esta senha já apareceu em vazamentos na internet. Escolha outra.";

export async function assertPasswordNotPwned(password: string, field: "password" | "newPassword", fetcher?: typeof fetch): Promise<void> {
  if (await isPasswordPwned(password, fetcher)) throw new ValidationError(PWNED_MESSAGE, { [field]: [PWNED_MESSAGE] });
}
