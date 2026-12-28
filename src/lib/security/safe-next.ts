/** Página inicial depois do login: o Lobby (Meu Escritório). */
export const HOME_PATH = "/escritorio";

/** Aceita apenas caminhos internos (evita open redirect). */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return HOME_PATH;
  return next;
}
