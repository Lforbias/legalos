import { addDays } from "@/lib/dates/ymd";
import { dayStatus } from "@/lib/deadlines/calculator";

/**
 * Relógio da intimação. Regras:
 * - Expediente eletrônico (PJe/eproc): sem consulta, a ciência é automática no fim de 10 dias corridos do envio
 *   (Lei 11.419/2006, art. 5º, § 3º — "ciência tácita"). Com ciência registrada, vale a data registrada.
 * - Diário (DJEN): publicação no 1º dia útil seguinte à disponibilização (Res. CNJ 455/2022).
 * - Em ambos o prazo começa no 1º dia útil seguinte à ciência/publicação (CPC, art. 224), pulando feriados forenses e a
 *   suspensão de 20/12 a 20/01.
 * Quando o mesmo ato chega pelas duas vias com inícios diferentes, a data mais cedo é a segura.
 */

export const TACIT_DAYS = 10;

export function nextBusinessDay(ymd: string, court?: string | null): string {
  let d = addDays(ymd, 1);
  for (let i = 0; i < 60 && !dayStatus(d, { applyRecess: true, forensic: true, court: court ?? null }).business; i++) d = addDays(d, 1);
  return d;
}

const BR = /(\d{2})\/(\d{2})\/(\d{4})/;
const brToYmd = (m: RegExpExecArray | null) => (m ? `${m[3]}-${m[2]}-${m[1]}` : null);

/** Lê do texto que o próprio robô gravou a ciência registrada no PJe e o prazo informado pelo tribunal. */
export function parseExpedienteText(content: string): { cienciaEm: string | null; prazoAte: string | null } {
  return {
    cienciaEm: brToYmd(new RegExp(`Ci[eê]ncia registrada em ${BR.source}`, "i").exec(content)),
    prazoAte: brToYmd(new RegExp(`Prazo(?: até|:)\\s*${BR.source}`, "i").exec(content)),
  };
}

export type ClockState = "CIENCIA_REGISTRADA" | "TACITA_PENDENTE" | "TACITA_OCORRIDA" | "PUBLICADA";
export type NoticeClock = {
  via: "expediente" | "diario";
  state: ClockState;
  /** Data da ciência (registrada, tácita já ocorrida ou tácita prevista) ou da publicação no diário. */
  intimationDate: string;
  /** 1º dia do prazo. */
  startDate: string;
  /** Só no expediente sem ciência: dias corridos até a ciência automática (0 = hoje). */
  daysToTacit: number | null;
  tacitDate: string | null;
  courtDeadline: string | null;
};

const diff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

export function expedienteClock(input: { sentOn: string; content: string; today: string; court?: string | null }): NoticeClock {
  const { cienciaEm, prazoAte } = parseExpedienteText(input.content);
  const tacit = addDays(input.sentOn, TACIT_DAYS);
  if (cienciaEm && cienciaEm <= tacit) return { via: "expediente", state: "CIENCIA_REGISTRADA", intimationDate: cienciaEm, startDate: nextBusinessDay(cienciaEm, input.court), daysToTacit: null, tacitDate: tacit, courtDeadline: prazoAte };
  const passed = input.today >= tacit;
  return { via: "expediente", state: passed ? "TACITA_OCORRIDA" : "TACITA_PENDENTE", intimationDate: tacit, startDate: nextBusinessDay(tacit, input.court), daysToTacit: passed ? null : diff(tacit, input.today), tacitDate: tacit, courtDeadline: prazoAte };
}

export function diarioClock(input: { availableOn: string; court?: string | null }): NoticeClock {
  let pub = addDays(input.availableOn, 1);
  for (let i = 0; i < 15 && !dayStatus(pub, { applyRecess: false }).business; i++) pub = addDays(pub, 1);
  return { via: "diario", state: "PUBLICADA", intimationDate: pub, startDate: nextBusinessDay(pub, input.court), daysToTacit: null, tacitDate: null, courtDeadline: null };
}

/** Mesmo ato pelas duas vias? Mesmo processo e datas de origem com até 7 dias de diferença. */
export const PAIR_WINDOW_DAYS = 7;
export function samePair(a: string, b: string): boolean {
  return Math.abs(diff(a, b)) <= PAIR_WINDOW_DAYS;
}

export function safest(a: NoticeClock, b: NoticeClock): { safe: NoticeClock; differs: boolean } {
  return { safe: a.startDate <= b.startDate ? a : b, differs: a.startDate !== b.startDate };
}
