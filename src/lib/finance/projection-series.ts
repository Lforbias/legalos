import { addDays, formatYmd, isYmd, weekday } from "@/lib/dates/ymd";
import { addMonthsClamped, fromCents, toCents } from "@/lib/finance/money";

export const PROJECTION_GROUPS = ["ano", "mes", "semana", "dia"] as const;
export type ProjectionGroup = (typeof PROJECTION_GROUPS)[number];

export const PROJECTION_LIMITS: Record<ProjectionGroup, number> = {
  dia: 366,
  semana: 104,
  mes: 60,
  ano: 20,
};

export const PROJECTION_GROUP_LABEL: Record<ProjectionGroup, string> = {
  ano: "Ano",
  mes: "Mês",
  semana: "Semana",
  dia: "Dia",
};

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export type ProjectionBucket = { key: string; label: string };
export type ProjectionDue = { dueDate: string; kind: "RECEIVABLE" | "PAYABLE"; total: string };
export type ProjectionPoint = { key: string; label: string; receivable: string; payable: string };
export type ProjectionSeries = {
  points: ProjectionPoint[];
  receivableTotal: string;
  payableTotal: string;
  difference: string;
};

export function projectionGroup(value?: string): ProjectionGroup {
  return (PROJECTION_GROUPS as readonly string[]).includes(value ?? "") ? (value as ProjectionGroup) : "mes";
}

const INVALID_DATES = "Informe datas válidas, entre 2000 e 2100.";

/** Data de calendário que existe e cujo ano faz sentido (o ano 0000, por exemplo, derruba a consulta no banco). */
export function isProjectionDate(value: string): boolean {
  return isYmd(value) && value >= "2000-01-01" && value <= "2100-12-31";
}

/** Padrão: de hoje até daqui a 6 meses. */
export function defaultProjectionRange(today: string): { from: string; to: string } {
  return { from: today, to: addMonthsClamped(today, 6) };
}

export function parseProjectionRange(fromRaw: string | undefined, toRaw: string | undefined, today: string): { from: string; to: string } | { error: string } {
  const defaults = defaultProjectionRange(today);
  const from = fromRaw || defaults.from;
  const to = toRaw || defaults.to;
  if (!isProjectionDate(from) || !isProjectionDate(to)) return { error: INVALID_DATES };
  if (from > to) return { error: "A data inicial precisa ser anterior ou igual à data final." };
  return { from, to };
}

/** Segunda-feira da semana da data. Domingo pertence à semana que começou na segunda anterior. */
export function weekStartMonday(ymd: string): string {
  const day = weekday(ymd);
  return addDays(ymd, day === 0 ? -6 : 1 - day);
}

export function bucketKey(ymd: string, group: ProjectionGroup): string {
  if (group === "dia") return ymd;
  if (group === "semana") return weekStartMonday(ymd);
  if (group === "mes") return ymd.slice(0, 7);
  return ymd.slice(0, 4);
}

export function bucketLabel(key: string, group: ProjectionGroup): string {
  if (group === "dia") return formatYmd(key);
  if (group === "semana") return `${formatYmd(key).slice(0, 5)} a ${formatYmd(addDays(key, 6)).slice(0, 5)}`;
  if (group === "mes") return `${MONTHS[Number(key.slice(5, 7)) - 1]}/${key.slice(2, 4)}`;
  return key;
}

function limitMessage(group: ProjectionGroup): string {
  const n = PROJECTION_LIMITS[group];
  const noun = group === "dia" ? "dias" : group === "semana" ? "semanas" : group === "mes" ? "meses" : "anos";
  return `Este período gera mais de ${n} ${noun}. Reduza o intervalo ou agrupe por um período maior.`;
}

/** Pontos do eixo, inclusive os vazios. Recusa intervalo invertido ou acima do limite do agrupamento. */
export function listProjectionBuckets(from: string, to: string, group: ProjectionGroup): ProjectionBucket[] | { error: string } {
  if (!isProjectionDate(from) || !isProjectionDate(to)) return { error: INVALID_DATES };
  if (from > to) return { error: "A data inicial precisa ser anterior ou igual à data final." };
  const keys: string[] = [];
  if (group === "dia") {
    for (let d = from; d <= to; d = addDays(d, 1)) keys.push(d);
  } else if (group === "semana") {
    for (let d = weekStartMonday(from), last = weekStartMonday(to); d <= last; d = addDays(d, 7)) keys.push(d);
  } else if (group === "mes") {
    let year = Number(from.slice(0, 4));
    let month = Number(from.slice(5, 7));
    const endYear = Number(to.slice(0, 4));
    const endMonth = Number(to.slice(5, 7));
    while (year < endYear || (year === endYear && month <= endMonth)) {
      keys.push(`${year}-${String(month).padStart(2, "0")}`);
      month += 1;
      if (month === 13) {
        month = 1;
        year += 1;
      }
    }
  } else {
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year += 1) keys.push(String(year));
  }
  if (keys.length > PROJECTION_LIMITS[group]) return { error: limitMessage(group) };
  return keys.map((key) => ({ key, label: bucketLabel(key, group) }));
}

export function fillProjectionSeries(buckets: ProjectionBucket[], rows: ProjectionDue[], group: ProjectionGroup): ProjectionSeries {
  const rec = new Map(buckets.map((b) => [b.key, 0n]));
  const pay = new Map(buckets.map((b) => [b.key, 0n]));
  for (const row of rows) {
    const key = bucketKey(row.dueDate, group);
    const cents = toCents(row.total) ?? 0n;
    if (row.kind === "RECEIVABLE" && rec.has(key)) rec.set(key, rec.get(key)! + cents);
    if (row.kind === "PAYABLE" && pay.has(key)) pay.set(key, pay.get(key)! + cents);
  }
  let receivableTotal = 0n;
  let payableTotal = 0n;
  const points = buckets.map((bucket) => {
    const receivable = rec.get(bucket.key) ?? 0n;
    const payable = pay.get(bucket.key) ?? 0n;
    receivableTotal += receivable;
    payableTotal += payable;
    return { key: bucket.key, label: bucket.label, receivable: fromCents(receivable), payable: fromCents(payable) };
  });
  return {
    points,
    receivableTotal: fromCents(receivableTotal),
    payableTotal: fromCents(payableTotal),
    difference: fromCents(receivableTotal - payableTotal),
  };
}
