export const REQUEST_STATUS_LABEL = { PENDING: "Pendente", RETURNED: "Devolvida com dúvida", DONE: "Concluída", CANCELED: "Cancelada" } as const;
export type RequestStatus = keyof typeof REQUEST_STATUS_LABEL;
export const REQUEST_STATUS_TONE = { PENDING: "warning", RETURNED: "danger", DONE: "success", CANCELED: "neutral" } as const;
