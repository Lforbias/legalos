/** Regras só de tela do balão e da caixa de texto (sem React, para poder testar). */

/** O que aparece no balão: o texto editado vale sobre o original. */
export const currentText = (m: { body: string | null; editedBody?: string | null }) => m.editedBody ?? m.body;

const RESENDABLE = new Set(["text", "image", "document", "audio", "video"]);
/** Mesmas condições do servidor para reenviar uma mensagem que falhou (modelo, automática e histórico ficam de fora). */
export const canResend = (m: { direction: string; status: string; type: string; automatic: boolean; historical?: boolean; deletedAt?: string | null }) =>
  m.direction === "OUT" && m.status === "FAILED" && !m.automatic && !m.historical && !m.deletedAt && RESENDABLE.has(m.type);

export type Draft = { text: string; note: boolean };
/**
 * Rascunho por conversa só na memória desta aba: some ao recarregar a página. Nada vai para o servidor nem para o
 * armazenamento do navegador (sigilo). A chave leva o usuário, e a marca de nota interna acompanha o texto para que
 * uma anotação nunca volte como mensagem ao cliente.
 */
export const drafts = new Map<string, Draft>();
export const draftKey = (userId: string, conversationId: string) => `${userId}:${conversationId}`;
/** Onde não há a opção "Nota interna" (fichas), um rascunho de nota não é carregado. */
export const loadDraft = (key: string, embedded: boolean): Draft => {
  const d = drafts.get(key);
  return d && !(embedded && d.note) ? d : { text: "", note: false };
};
export const saveDraft = (key: string, draft: Draft, embedded: boolean) => {
  if (draft.text) drafts.set(key, draft);
  else if (!(embedded && drafts.get(key)?.note)) drafts.delete(key);
};
