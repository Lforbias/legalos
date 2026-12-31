/** Referência do último erro que a pessoa viu (só o código; nenhum conteúdo). Vai junto se ela reportar em seguida. */
export const ERROR_REF_COOKIE = "legalos_last_error";
export const ERROR_REF_TTL_SECONDS = 30 * 60;
const ERROR_REF_PATTERN = /^[A-Za-z0-9-]{4,64}$/;

export const validErrorRef = (value: unknown): string | null => (typeof value === "string" && ERROR_REF_PATTERN.test(value) ? value : null);

/** No navegador (telas de erro). O servidor grava o mesmo cookie quando uma ação falha. */
export function rememberErrorRef(ref: string) {
  if (!validErrorRef(ref)) return;
  document.cookie = `${ERROR_REF_COOKIE}=${ref}; Max-Age=${ERROR_REF_TTL_SECONDS}; Path=/; SameSite=Lax`;
}
