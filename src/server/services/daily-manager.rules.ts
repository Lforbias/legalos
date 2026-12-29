/** Regras do gestor diário que não dependem da IA (funções puras). O código só AUMENTA a urgência, nunca baixa. */
import { addDays, diffDays, formatYmd, isYmd, weekday } from "@/lib/dates/ymd";

export const URGENT_DAYS = 5;
const WEEKDAYS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
export const weekdayName = (ymd: string) => WEEKDAYS[weekday(ymd)]!;
export const dayLabel = (ymd: string) => `${weekdayName(ymd)}, ${formatYmd(ymd)}`;

export type CriticalDate = { date: string; label: string };

/** Perícia ou audiência com data citada pelo cliente ("amanhã", "dia 30", "30/12"). `at` é o dia da mensagem. */
export function dateInText(text: string, at: string): CriticalDate | null {
  const subject = /per[ií]cia|audi[eê]ncia/i.exec(text)?.[0];
  if (!subject) return null;
  const label = `${subject[0]!.toUpperCase()}${subject.slice(1).toLowerCase()} citada na conversa`;
  const t = text.toLowerCase();
  if (t.includes("depois de amanh")) return { date: addDays(at, 2), label };
  if (/amanh[ãa]/.test(t)) return { date: addDays(at, 1), label };
  if (/(^|\s)hoje($|[\s,.!?])/.test(t)) return { date: at, label };
  const numeric = /\b(\d{1,2})\/(\d{1,2})\b/.exec(t);
  const day = numeric ? null : /\bdia (\d{1,2})\b/.exec(t);
  if (!numeric && !day) return null;
  let year = Number(at.slice(0, 4));
  let month = numeric ? Number(numeric[2]) : Number(at.slice(5, 7));
  const d = Number((numeric ?? day)![1]);
  const ymd = () => `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  // Data que já passou há muito tempo é a do ano (ou mês) seguinte.
  if (day && d < Number(at.slice(8, 10))) month++;
  if (month > 12) { month = 1; year++; }
  if (numeric && isYmd(ymd()) && diffDays(at, ymd()) > 30) year++;
  return isYmd(ymd()) ? { date: ymd(), label } : null;
}

/** A data futura mais próxima entre agenda, prazos, IA e texto. */
export function nearestDate(today: string, candidates: (CriticalDate | null)[]): CriticalDate | null {
  return candidates
    .filter((c): c is CriticalDate => !!c && isYmd(c.date) && c.date >= today && diffDays(c.date, today) <= 366)
    .sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
}

/** Motivo para levar à responsável do escritório, quando a IA não levantou nenhum. */
export function ruleException(today: string, pendingOf: string, critical: CriticalDate | null, clientTexts: string[]): string | null {
  if (critical && pendingOf !== "NONE" && diffDays(critical.date, today) <= (pendingOf === "OFFICE" ? URGENT_DAYS : 2)) {
    return `${critical.label}: ${dayLabel(critical.date)}. ${pendingOf === "OFFICE" ? "O cliente aguarda resposta." : "Falta retorno do cliente."}`;
  }
  if (pendingOf === "OFFICE" && clientTexts.some((t) => /\bgolpe\b/i.test(t))) return "O cliente fala em golpe: conferir hoje.";
  return null;
}

const OPINION = /tem direito|\binss\s+(n[ãa]o\s+)?(paga|pagar[áa]|desconta|vai|costuma|devolve|concede)|\bser[áa]\s+(pago|descontado|concedido|devolvido|negado)|\bgarant(o|imos|ido|ida)\b|causa ganha|com certeza/i;
const AFTER_BREAK = /(ap[óo]s|depois d[oe])\s+(o\s+)?recesso|(em|s[óo]) janeiro/i;

/** Troca por um texto neutro a sugestão que dá parecer ou adia o retorno para depois da data que aperta. */
export function safeSuggestion(suggestion: string, contactName: string, today: string, critical: CriticalDate | null): { text: string; note: string | null } {
  const late = !!critical && diffDays(critical.date, today) <= 15 && AFTER_BREAK.test(suggestion);
  if (!late && !OPINION.test(suggestion)) return { text: suggestion, note: null };
  const first = /^[\p{L}]+/u.exec(contactName.trim())?.[0]?.toLowerCase();
  const hello = first ? `Olá, ${first[0]!.toUpperCase()}${first.slice(1)}!` : "Olá!";
  return {
    text: `${hello} Recebemos sua mensagem. Vamos verificar com a advogada responsável e já retornamos.`,
    note: late ? "A sugestão da IA deixava o retorno para depois da data: troquei por um texto neutro." : "A sugestão da IA afirmava direito ou pagamento: troquei por um texto neutro.",
  };
}

/** Senha e dado bancário não vão ao provedor de IA (CPF, CNPJ e e-mail são ocultados à parte). */
export function maskSecrets(text: string): string {
  return text
    .replace(/(\bsenha\b[^\n:=]{0,30}?(?::|=|\sé\s|\seh\s)\s*)\S+/gi, "$1[OCULTO]")
    .replace(/(\bsenha\b(?:\s+(?:do|da|no|de)\s+\S+)?\s+)(?=\S*\d)\S{4,}/gi, "$1[OCULTO]")
    .replace(/(\b(?:ag[êe]ncia|conta(?:\s+corrente|\s+poupan[çc]a)?|pix|chave pix)\b\s*(?:n[ºo.]*\s*)?(?:[:=-]|é)?\s*)\+?\d[\d.\-/() ]{2,}\d/gi, "$1[OCULTO]");
}

export type Group = "urgent" | "reply" | "chase" | "check" | "waiting";
export const GROUP_ORDER: Group[] = ["urgent", "reply", "chase", "check", "waiting"];

/** Cada conversa aparece em um grupo só, pela ordem acima. */
export function groupOf(today: string, i: { pendingOf: string; exception: string | null; critical: string | null; taskId: string | null; unsavedFiles: number; archiveHint: boolean; note: string | null; newMessage: boolean }): Group | null {
  if (i.exception || (i.critical && i.pendingOf !== "NONE" && i.critical >= today && diffDays(i.critical, today) <= URGENT_DAYS)) return "urgent";
  if (i.pendingOf === "OFFICE" || i.newMessage) return "reply";
  if (i.pendingOf === "CLIENT" && i.taskId) return "chase";
  if (i.unsavedFiles > 0 || i.archiveHint || i.note) return "check";
  return i.pendingOf === "CLIENT" ? "waiting" : null;
}
