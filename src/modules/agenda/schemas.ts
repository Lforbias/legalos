import { z } from "zod";
import { isYmd } from "@/lib/dates/ymd";

const text = (max: number) => z.string().trim().max(max, `Máximo de ${max} caracteres.`);
const uuidOrEmpty = z.string().refine((v) => v === "" || z.uuid().safeParse(v).success, "Identificador inválido.");
const time = z.string().refine((v) => v === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(v), "Horário inválido (use HH:MM).");

export const EVENT_KINDS = ["HEARING", "MEETING", "DILIGENCE", "OTHER"] as const;
export const EVENT_KIND_LABEL: Record<(typeof EVENT_KINDS)[number], string> = { HEARING: "Audiência", MEETING: "Reunião", DILIGENCE: "Diligência", OTHER: "Outro" };
/** Sem permissão de prazo, "Audiência" não é oferecida como tipo. */
export const eventKindsFor = (canHearing: boolean) => (canHearing ? EVENT_KINDS : EVENT_KINDS.filter((k) => k !== "HEARING"));

export const eventSchema = z
  .object({
    title: z.string().trim().min(3, "Informe um título (mín. 3 caracteres).").max(200),
    kind: z.enum(EVENT_KINDS),
    date: z.string().refine(isYmd, "Informe a data."),
    allDay: z.boolean(),
    startTime: time,
    endTime: time,
    location: text(200),
    description: text(2000),
    caseId: uuidOrEmpty,
    clientId: uuidOrEmpty,
    assigneeId: uuidOrEmpty.optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.allDay && v.startTime === "") ctx.addIssue({ code: "custom", path: ["startTime"], message: "Informe o horário de início ou marque “dia inteiro”." });
    if (!v.allDay && v.endTime && v.startTime && v.endTime < v.startTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "O término não pode ser anterior ao início." });
  });
export type EventInput = z.infer<typeof eventSchema>;

export const EMPTY_EVENT: EventInput = { title: "", kind: "MEETING", date: "", allDay: false, startTime: "09:00", endTime: "", location: "", description: "", caseId: "", clientId: "" };

/**
 * Sugestão para um compromisso novo: a próxima hora cheia, com 1 hora de duração. Fora do expediente (depois das 18h)
 * passa para o próximo dia útil às 09:00. Um dia escolhido no calendário (`date`) é mantido.
 */
export function suggestedSlot({ date, today, hour }: { date?: string; today: string; hour: number }) {
  const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const slot = (day: string, h: number) => ({ date: day, startTime: hh(h), endTime: hh(h + 1) });
  if (date && date !== today) return slot(date, 9);
  const next = hour + 1;
  if (next <= 18) return slot(today, Math.max(next, 9));
  if (date) return { date, startTime: hh(Math.min(next, 23)), endTime: "" };
  const d = new Date(`${today}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return slot(d.toISOString().slice(0, 10), 9);
}

export const HEARING_OUTCOMES = ["HELD", "POSTPONED", "SETTLED"] as const;
export const HEARING_OUTCOME_LABEL: Record<(typeof HEARING_OUTCOMES)[number], string> = { HELD: "Realizada", POSTPONED: "Adiada", SETTLED: "Houve acordo" };
export const hearingOutcomeSchema = z.object({ outcome: z.enum(HEARING_OUTCOMES, "Escolha o que aconteceu."), note: text(1000) });
export type HearingOutcomeInput = z.infer<typeof hearingOutcomeSchema>;
