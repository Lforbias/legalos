import { z } from "zod";

const ymd = z.iso.date("Informe a data.");
export const settlementSchema = z.object({
  caseId: z.uuid(),
  clientId: z.union([z.uuid(), z.literal("")]),
  responsibleId: z.uuid("Escolha quem acompanha."),
  parcels: z.array(z.object({ dueDate: ymd, amount: z.string().trim().min(1, "Informe o valor.").max(20) })).min(1, "Informe ao menos uma parcela.").max(120, "No máximo 120 parcelas."),
  penaltyPercent: z.string().trim().max(10),
  penaltyBase: z.enum(["PARCELA", "SALDO"]),
  reportDays: z.string().trim().regex(/^(\d{1,3})?$/, "Informe só o número de dias."),
  notes: z.string().trim().max(1000),
  /** honorários do escritório sobre cada parcela; vazio = não lançar no Financeiro */
  feePercent: z.string().trim().max(10),
});
export type SettlementInput = z.infer<typeof settlementSchema>;
