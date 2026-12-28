/** Chave (em `documents.external_key`) que liga o documento à mensagem do WhatsApp de origem, por destino. */
export const archiveKey = (messageId: string, owner: { clientId: string } | { caseId: string }) =>
  "clientId" in owner ? `whatsapp:${messageId}:client:${owner.clientId}` : `whatsapp:${messageId}:case:${owner.caseId}`;
