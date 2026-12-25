import { ValidationError } from "@/lib/permissions/check";

/** "Antes → depois" mostrado a quem aprova. Campo apagado aparece como (apagar), nunca some da tela. */
export function changePreview(rows: [label: string, before: unknown, after: unknown][]): string {
  const show = (v: unknown, empty: string) => (v === null || v === undefined || v === "" ? empty : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v).split("-").reverse().join("/") : String(v));
  return rows.map(([label, before, after]) => `${label}: ${show(before, "(vazio)")} → ${show(after, "(apagar)")}`).join("\n").slice(0, 6000);
}

/** A leitura oculta CPF, CNPJ e e-mail: gravar o marcador por cima apagaria o dado verdadeiro. */
export function assertNoMask(p: Record<string, unknown>) {
  if (Object.entries(p).some(([k, v]) => k !== "changePreview" && typeof v === "string" && /\[(CPF|CNPJ|E-MAIL)\]/.test(v))) throw new ValidationError("O texto contém um dado ocultado ([CPF], [CNPJ] ou [E-MAIL]). Informe o valor verdadeiro ou não altere este campo.");
}
