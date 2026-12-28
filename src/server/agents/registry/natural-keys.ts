import { isValidCnj, onlyDigits } from "@/lib/validation/br-documents";

/**
 * Chaves naturais de idempotência, derivadas NO SERVIDOR a partir dos argumentos já validados.
 * Valem para o escritório inteiro: duas cadeias (ou duas pessoas) não geram duas propostas para o mesmo CNJ.
 * CPF/CNPJ entra aqui quando as propostas de cliente aceitarem documento (hoje a IA não grava documento de cliente).
 * Devolve null quando não há chave natural (o gateway usa então a chave do modelo ou o hash dos argumentos).
 */
type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const DERIVERS: Record<string, (a: Args) => string | null> = {
  propor_processo: (a) => {
    const n = str(a.number);
    return n && isValidCnj(n) ? `cnj:${onlyDigits(n)}` : null;
  },
};

export function naturalKey(tool: string, args: Args): string | null {
  return DERIVERS[tool]?.(args) ?? null;
}
