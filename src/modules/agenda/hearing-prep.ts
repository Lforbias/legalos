import { z } from "zod";

export const MAX_WITNESSES = 15;

const text = (max: number) => z.string().trim().max(max, `Máximo de ${max} caracteres.`);

export const hearingPrepSchema = z.object({
  claims: text(4000),
  evidence: text(4000),
  settlementFloor: text(20),
  witnesses: z
    .array(z.object({ name: text(120).min(1, "Informe o nome da testemunha."), phone: text(30), confirmed: z.boolean() }))
    .max(MAX_WITNESSES, `No máximo ${MAX_WITNESSES} testemunhas.`),
  /** Quando as anotações abertas na tela foram salvas pela última vez ("" = ainda não havia). */
  version: z.string(),
});
export type HearingPrepInput = z.infer<typeof hearingPrepSchema>;
export type Witness = HearingPrepInput["witnesses"][number];
