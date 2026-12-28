/** Contagem de tempo de um pedido de assinatura: "há 40 min", "há 5 h", "há 3 dias". */
export const SIGNATURE_REMIND_OPTIONS = [
  { hours: 24, label: "1 dia" },
  { hours: 48, label: "2 dias" },
  { hours: 72, label: "3 dias" },
  { hours: 120, label: "5 dias" },
  { hours: 168, label: "7 dias" },
] as const;
export const DEFAULT_REMIND_HOURS = 72;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function elapsedLabel(from: Date, now: Date = new Date()): string {
  const ms = Math.max(0, now.getTime() - from.getTime());
  if (ms < MIN) return "agora há pouco";
  if (ms < HOUR) return `há ${Math.floor(ms / MIN)} min`;
  if (ms < 48 * HOUR) return `há ${Math.floor(ms / HOUR)} h`;
  const days = Math.floor(ms / DAY);
  return `há ${days} dias`;
}

type Timing = { status: string; sentAt: Date; lastReminderAt?: Date | null; remindAfterHours: number };

/** A contagem do prazo de cobrança começa no envio e recomeça a cada cobrança registrada. */
const basis = (r: Timing) => (r.lastReminderAt ?? r.sentAt).getTime();

/** Faltam quantas horas para o prazo de cobrança (negativo = já passou). */
export function hoursUntilDue(r: Pick<Timing, "sentAt" | "lastReminderAt" | "remindAfterHours">, now: Date = new Date()): number {
  return Math.round((basis({ ...r, status: "PENDING" }) + r.remindAfterHours * HOUR - now.getTime()) / HOUR);
}

/** Pendente e já passou do prazo de cobrança. */
export function isSignatureOverdue(r: Timing, now: Date = new Date()): boolean {
  return r.status === "PENDING" && now.getTime() - basis(r) >= r.remindAfterHours * HOUR;
}

/** Muito atrasada: o dobro do prazo de cobrança. */
export function isSignatureVeryOverdue(r: Timing, now: Date = new Date()): boolean {
  return r.status === "PENDING" && now.getTime() - basis(r) >= 2 * r.remindAfterHours * HOUR;
}
