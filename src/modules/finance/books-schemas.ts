import { z } from "zod";
import { isYmd } from "@/lib/dates/ymd";
import { parseMoneyBR } from "@/lib/validation/money";

const uuid = z.uuid("Identificador inválido.");
const uuidOrEmpty = z.string().refine((v) => v === "" || z.uuid().safeParse(v).success, "Identificador inválido.");
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido. Use AAAA-MM.");

export const reviewDecisionSchema = z.object({
  categoryId: uuidOrEmpty.optional(),
  costCenterId: uuidOrEmpty.optional(),
  clientId: uuidOrEmpty.optional(),
  nfseNumber: z.string().trim().max(40).optional(),
  note: z.string().trim().max(500).optional(),
});
export type ReviewDecisionInput = z.infer<typeof reviewDecisionSchema>;

export const cadenceSchema = z.enum(["DAILY", "WEEKLY", "MONTHLY"]);

export const ledgerAccountSchema = z.object({
  code: z.string().trim().regex(/^\d+(\.\d+){0,5}$/, "Use números separados por ponto. Exemplo: 5.1.20"),
  name: z.string().trim().min(2, "Informe o nome.").max(120),
  type: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]),
});
export type LedgerAccountInput = z.infer<typeof ledgerAccountSchema>;
export const LEDGER_TYPE_LABEL = { ASSET: "Ativo", LIABILITY: "Passivo", EQUITY: "Patrimônio líquido", REVENUE: "Receita", EXPENSE: "Despesa" } as const;

const money = z.string().trim().refine((v) => parseMoneyBR(v) !== null, "Informe um valor válido. Exemplo: 1.234,56");
export const thirdPartySchema = z.object({
  clientId: uuid.or(z.literal("")).refine((v) => v !== "", "Escolha o cliente."),
  /** Processo do alvará ou depósito (opcional). */
  caseId: uuid.or(z.literal("")).optional(),
  amount: money,
  date: z.string().trim().refine(isYmd, "Data inválida."),
  description: z.string().trim().min(3, "Descreva.").max(200),
});
export type ThirdPartyFormInput = z.infer<typeof thirdPartySchema>;
export const retainFeeSchema = thirdPartySchema.extend({ accountId: z.string().refine((v) => z.uuid().safeParse(v).success, "Escolha a conta que recebe os honorários.") });
export type RetainFeeFormInput = z.infer<typeof retainFeeSchema>;

export const reopenSchema = z.object({ month: monthSchema, reason: z.string().trim().min(5, "Informe o motivo (mínimo 5 caracteres).").max(500) });
