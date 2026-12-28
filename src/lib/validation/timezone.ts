export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Fusos oferecidos na interface (Brasil + alguns comuns). A validação aceita qualquer fuso IANA válido. */
export const TIMEZONE_OPTIONS = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Belem",
  "America/Fortaleza",
  "America/Recife",
  "America/Bahia",
  "America/Cuiaba",
  "America/Campo_Grande",
  "America/Rio_Branco",
  "America/Noronha",
  "America/New_York",
  "Europe/Lisbon",
  "UTC",
] as const;

const TIMEZONE_LABELS: Record<(typeof TIMEZONE_OPTIONS)[number], string> = {
  "America/Sao_Paulo": "Brasília, São Paulo, Sul (GMT-3)",
  "America/Manaus": "Manaus (GMT-4)",
  "America/Belem": "Belém (GMT-3)",
  "America/Fortaleza": "Fortaleza (GMT-3)",
  "America/Recife": "Recife (GMT-3)",
  "America/Bahia": "Salvador (GMT-3)",
  "America/Cuiaba": "Cuiabá (GMT-4)",
  "America/Campo_Grande": "Campo Grande (GMT-4)",
  "America/Rio_Branco": "Rio Branco (GMT-5)",
  "America/Noronha": "Fernando de Noronha (GMT-2)",
  "America/New_York": "Nova York (EUA)",
  "Europe/Lisbon": "Lisboa (Portugal)",
  UTC: "Horário universal (UTC)",
};

/** Nome em português do fuso; um fuso fora da lista aparece pelo próprio código. */
export function timezoneLabel(tz: string): string {
  return TIMEZONE_LABELS[tz as keyof typeof TIMEZONE_LABELS] ?? tz;
}
