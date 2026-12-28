/** Constantes do botão "Reportar problema / sugerir melhoria" (usadas no navegador e no servidor). */
export const FEEDBACK_KINDS = ["PROBLEM", "SUGGESTION"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_KIND_LABEL: Record<FeedbackKind, string> = { PROBLEM: "Problema", SUGGESTION: "Sugestão de melhoria" };
export const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = { OPEN: "Aberto", IN_PROGRESS: "Em andamento", RESOLVED: "Resolvido" };

export const FEEDBACK_DESCRIPTION_MIN = 5;
export const FEEDBACK_DESCRIPTION_MAX = 4000;
/** As ações do servidor aceitam até 1 MB por envio: o anexo fica abaixo disso (o navegador reduz capturas grandes). */
export const FEEDBACK_ATTACHMENT_MAX_BYTES = 900 * 1024;
export const FEEDBACK_ATTACHMENT_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "pdf"] as const;
