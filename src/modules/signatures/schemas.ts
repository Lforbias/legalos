import { z } from "zod";
import { uuidSchema } from "@/lib/validation/common";

export const SIGNATURE_KINDS = ["PROCURACAO", "CONTRATO", "DECLARACAO", "OUTRO"] as const;
export const SIGNATURE_KIND_LABEL: Record<(typeof SIGNATURE_KINDS)[number], string> = {
  PROCURACAO: "Procuração",
  CONTRATO: "Contrato de honorários",
  DECLARACAO: "Declaração",
  OUTRO: "Outro documento",
};
export const SIGNATURE_STATUS_LABEL = { PENDING: "Aguardando assinatura", SIGNED: "Assinada", REFUSED: "Recusada", CANCELED: "Cancelada" } as const;
/** Provedores: MANUAL = o escritório marca o resultado. ASSINA_AI entra quando houver API. */
export const SIGNATURE_PROVIDERS = ["MANUAL"] as const;

const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

export const createSignatureSchema = z.object({
  title: z.string().trim().min(2, "Informe o nome do documento.").max(200),
  kind: z.enum(SIGNATURE_KINDS).default("PROCURACAO"),
  signerName: z.string().trim().min(2, "Informe quem vai assinar.").max(200),
  signerEmail: optionalText(254).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "E-mail inválido."),
  signerPhone: optionalText(30),
  documentUrl: optionalText(1000),
  clientId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  caseId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  remindAfterHours: z.coerce.number().int().min(1).max(24 * 60).default(72),
  notes: optionalText(2000),
});
export type CreateSignatureInput = z.infer<typeof createSignatureSchema>;

export const resolveSignatureSchema = z.object({
  outcome: z.enum(["SIGNED", "REFUSED", "CANCELED"]),
  signedUrl: optionalText(1000),
});
