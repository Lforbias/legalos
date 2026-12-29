export const CHARGE_FILTERS = ["todas", "sem", "gerada"] as const;
export type ChargeFilter = (typeof CHARGE_FILTERS)[number];

export function chargeFilter(value?: string): ChargeFilter {
  return (CHARGE_FILTERS as readonly string[]).includes(value ?? "") ? (value as ChargeFilter) : "todas";
}

export function chargeBadgeLabel(generated: boolean, pixExpired = false): string {
  if (generated) return "Cobrança gerada";
  return pixExpired ? "Pix vencido" : "Sem cobrança";
}

/** Só recebimento em aberto ou parcial entra na fila de cobrança. */
export function needsChargeSignal(kind: string, status: string): boolean {
  return kind === "RECEIVABLE" && (status === "OPEN" || status === "PARTIAL");
}
