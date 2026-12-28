/** Datas são armazenadas em UTC e apresentadas no fuso do usuário/escritório. */
export function formatDateTime(date: Date | string, timeZone = "America/Sao_Paulo", locale = "pt-BR"): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(date));
}

export function formatDate(date: Date | string, timeZone = "America/Sao_Paulo", locale = "pt-BR"): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeZone }).format(new Date(date));
}

export function relativeTime(date: Date | string, now = new Date(), locale = "pt-BR"): string {
  const diffSec = Math.round((new Date(date).getTime() - now.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(diffSec);
  if (abs < 60) return rtf.format(diffSec, "second");
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  return rtf.format(Math.round(diffSec / 86400), "day");
}

/** "hoje 14:05", "ontem 09:10" ou data e hora curtas, sempre no fuso informado. */
export function formatDayTime(date: Date | string, timeZone = "America/Sao_Paulo", now = new Date()): string {
  const day = formatDate(date, timeZone);
  const time = new Intl.DateTimeFormat("pt-BR", { timeStyle: "short", timeZone }).format(new Date(date));
  if (day === formatDate(now, timeZone)) return `hoje ${time}`;
  if (day === formatDate(new Date(now.getTime() - 86_400_000), timeZone)) return `ontem ${time}`;
  return formatDateTime(date, timeZone);
}
