/** Rótulos para telas (sem dependência de node:crypto: pode ir para o navegador). */
export const SIGNER_STATUS_LABEL: Record<string, string> = { PENDING: "Aguardando", SIGNED: "Assinou", REFUSED: "Recusou", EXPIRED: "Expirou", CANCELED: "Cancelado" };

/** Rótulos da verificação de identidade (sem dependências de servidor: a tela do advogado importa daqui). */
export const OCR_LABEL: Record<string, string> = { MATCH: "Conferido pela leitura automática", REVIEW: "Precisa de revisão", UNAVAILABLE: "Leitura automática indisponível: precisa de revisão" };
export const DECISION_LABEL: Record<string, string> = { PENDING: "Aguardando revisão", APPROVED: "Aprovada", REJECTED: "Reprovada", SUPERSEDED: "Substituída" };
