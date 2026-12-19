import { z } from "zod";
import { normalizeWaId } from "@/lib/whatsapp/phone";
import { MAX_SIGNERS, isValidCpf } from "@/lib/signatures/legalos";
import { uuidSchema } from "@/lib/validation/common";
import { SIGNATURE_KINDS } from "./schemas";

const optional = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const legalosSignerSchema = z.object({
  name: z.string().trim().min(3, "Informe o nome completo de quem vai assinar.").max(200),
  channel: z.enum(["EMAIL", "WHATSAPP"]).default("EMAIL"),
  email: optional(254),
  phone: optional(30),
  cpf: optional(20),
}).superRefine((v, ctx) => {
  if (v.channel === "EMAIL" && !(v.email && EMAIL_RE.test(v.email))) ctx.addIssue({ code: "custom", path: ["email"], message: `Informe um e-mail válido para ${v.name || "o signatário"}.` });
  if (v.channel === "WHATSAPP" && !(v.phone && normalizeWaId(v.phone))) ctx.addIssue({ code: "custom", path: ["phone"], message: `Informe o celular com DDD de ${v.name || "o signatário"}.` });
  if (v.email && !EMAIL_RE.test(v.email)) ctx.addIssue({ code: "custom", path: ["email"], message: "E-mail inválido." });
  if (v.cpf && !isValidCpf(v.cpf)) ctx.addIssue({ code: "custom", path: ["cpf"], message: `CPF inválido de ${v.name || "o signatário"}.` });
});
export type LegalosSignerInput = z.infer<typeof legalosSignerSchema>;

export const createLegalosSchema = z.object({
  title: z.string().trim().min(2, "Informe o nome do documento.").max(200),
  kind: z.enum(SIGNATURE_KINDS).default("PROCURACAO"),
  clientId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  caseId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  documentId: uuidSchema.optional().or(z.literal("").transform(() => undefined)),
  sequential: z.coerce.boolean().default(false),
  requireIdentity: z.coerce.boolean().default(false),
  /** Ao concluir: compartilha o PDF selado com o portal do cliente e avisa o cliente. Exige cliente no pedido. */
  shareWithPortal: z.boolean().default(false),
  expiresInDays: z.coerce.number().int().min(1).max(90).default(15),
  remindAfterHours: z.coerce.number().int().min(1).max(24 * 60).default(72),
  message: optional(500),
  signers: z.array(legalosSignerSchema).min(1, "Informe ao menos um signatário.").max(MAX_SIGNERS, `No máximo ${MAX_SIGNERS} signatários.`),
});
export type CreateLegalosInput = z.infer<typeof createLegalosSchema>;

export const publicSignSchema = z.object({
  typedName: z.string().trim().min(3, "Digite seu nome completo.").max(200),
  accepted: z.literal(true, { error: "Marque a ciência e concordância para assinar." }),
  code: z.string().trim().regex(/^\d{6}$/, "O código tem 6 números."),
});
