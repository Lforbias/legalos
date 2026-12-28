import { plural } from "@/lib/format/plural";
/** Duração em minutos para leitura humana: "45s", "12 min", "5,7 h", "3,2 dia(s)". */
export function formatMinutes(m: number | null | undefined): string {
  if (m === null || m === undefined || Number.isNaN(m)) return "—";
  if (m < 1) return `${Math.round(m * 60)}s`;
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 60 * 24) return `${(m / 60).toFixed(1).replace(".", ",")} h`;
  return `${(m / 1440).toFixed(1).replace(".", ",")} ${plural((m / 1440).toFixed(1), "dia", "dias")}`;
}
