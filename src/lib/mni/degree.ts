export type MniDegree = "1g" | "2g";

/**
 * A conexão não tem campo de grau: ele é lido do endereço (`/segundograu/`, `pje2g.`, `/2g/`) ou do nome ("2º grau").
 * Sem nenhuma marca, vale o 1º grau (chave antiga).
 */
export function connectionDegree(c: { endpointUrl: string; label: string }): MniDegree {
  if (/segundo-?grau|2o?-?grau|(?:pje|eproc|[./_-])2g(?![a-z0-9])/i.test(c.endpointUrl)) return "2g";
  return /(?:^|[^0-9])2\s*[º°o]\.?\s*grau|segundo grau|\b2g\b/i.test(c.label) ? "2g" : "1g";
}

/** Chave de deduplicação: o 1º grau mantém a chave antiga; o 2º grau ganha sufixo. */
export const degreeKey = (key: string, degree: MniDegree) => (degree === "2g" ? `${key.slice(0, 197)}:2g` : key.slice(0, 200));
