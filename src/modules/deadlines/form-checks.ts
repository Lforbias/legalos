/** Alertas do formulário de prazo (só avisam: a contagem continua em lib/deadlines). */
export const countKey = (v: { startDate: string; days: string; countType: string }) => `${v.startDate}|${v.days}|${v.countType}`;

/** `baseline` = dados com que a data fatal foi calculada ou informada; null = nada a comparar. */
export const isDueDateStale = (baseline: string | null, current: string, dueDate: string) => Boolean(dueDate) && baseline !== null && baseline !== current;

export const isPastDueDate = (dueDate: string, today: string) => /^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate < today;
