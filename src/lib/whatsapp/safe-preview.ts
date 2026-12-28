/** Authentication enrollment links must not leak into conversation lists or dashboards. */
export function safeChatPreview(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.replace(/otpauth(?:-migration)?:\/\/[^\s<>"']*/gi, "[Dados de autenticação ocultos]");
}

/** Prévia de uma linha para a lista de conversas: espaços colapsados e corte sem partir emoji (meio emoji o banco recusa). */
export function previewLine(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, " ");
  return flat.length <= max ? flat : Array.from(flat).slice(0, max).join("");
}

/** Começo da prévia na lista quando o envio falhou. */
export const FAILED_PREFIX = "Não enviada: ";
