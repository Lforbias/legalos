/** Texto que vale HOJE: a edição do remetente substitui o original, e o que foi apagado é marcado. O original continua guardado. */
export function currentText(m: { body: string | null; editedBody?: string | null; deletedAt?: Date | string | null }): string | null {
  const text = m.editedBody ?? m.body;
  if (m.deletedAt) return `(apagada pelo remetente) ${text ?? ""}`.trim();
  return m.editedBody != null ? `${m.editedBody} (editada)` : m.body;
}

export const DELETED_PREVIEW = "Mensagem apagada";
