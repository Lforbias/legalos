import { UFS } from "@/lib/mni/tribunals";

/**
 * Tribunal deduzido do próprio número CNJ (J.TR). O sistema do tribunal só é preenchido quando é certo para o escritório
 * (TJSP = eproc); nos outros fica em branco para ninguém consultar o portal errado.
 */
export function courtFromCnj(digits: string): { court: string; courtState: string; courtSystem: "" | "eproc" } {
  const segment = digits.slice(13, 14);
  const tr = Number(digits.slice(14, 16));
  let court = "";
  let courtState = "";
  if (segment === "8" && UFS[tr - 1]) {
    courtState = UFS[tr - 1]!;
    court = courtState === "DF" ? "TJDFT" : `TJ${courtState}`;
  } else if (segment === "4" && tr >= 1 && tr <= 6) court = `TRF${tr}`;
  else if (segment === "5" && tr >= 1 && tr <= 24) court = `TRT${tr}`;
  return { court, courtState, courtSystem: court === "TJSP" ? "eproc" : "" };
}
