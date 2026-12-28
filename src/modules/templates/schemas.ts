import { z } from "zod";

const uuidOrEmpty = z.string().refine((v) => v === "" || z.uuid().safeParse(v).success, "Identificador inválido.");

export const templateSchema = z.object({
  name: z.string().trim().min(3, "Informe um nome (mín. 3 caracteres).").max(120, "Máximo de 120 caracteres."),
  description: z.string().trim().max(500, "Máximo de 500 caracteres."),
  category: z.string().trim().max(60, "Máximo de 60 caracteres."),
  body: z.string().min(1, "Escreva o texto do modelo.").max(100000, "Máximo de 100.000 caracteres."),
  active: z.boolean(),
});
export type TemplateFormInput = z.infer<typeof templateSchema>;
export const EMPTY_TEMPLATE: TemplateFormInput = { name: "", description: "", category: "", body: "", active: true };

export const generateSchema = z
  .object({
    templateId: z.uuid("Escolha um modelo."),
    target: z.enum(["case", "client"]),
    caseId: uuidOrEmpty,
    clientId: uuidOrEmpty,
    title: z.string().trim().max(120, "Máximo de 120 caracteres."),
    /** "" = timbrado padrão; "none" = sem timbrado. */
    letterheadId: z.string().refine((v) => v === "" || v === "none" || z.uuid().safeParse(v).success, "Timbrado inválido.").optional(),
  })
  .superRefine((v, ctx) => {
    if (v.target === "case" && !v.caseId) ctx.addIssue({ code: "custom", path: ["caseId"], message: "Escolha o processo." });
    if (v.target === "client" && !v.clientId) ctx.addIssue({ code: "custom", path: ["clientId"], message: "Escolha o cliente." });
  });
export type GenerateInput = z.infer<typeof generateSchema>;

export const TEMPLATE_EXAMPLE = `# PROCURAÇÃO AD JUDICIA

Pelo presente instrumento, {{cliente.nome}}, inscrito(a) sob o CPF/CNPJ {{cliente.documento}}, residente em {{cliente.endereco}}, nomeia e constitui como seu(sua) procurador(a) o(a) advogado(a) {{advogado.nome}}, do escritório {{escritorio.nome}}, para o foro em geral, em especial para atuar no processo {{processo.numero}}.

{{data.hoje_extenso}}.`;

/** Modelos prontos oferecidos quando o escritório ainda não tem nenhum: abrem o formulário já preenchido, para revisar antes de salvar. */
export const TEMPLATE_STARTERS: Record<"contrato" | "procuracao", TemplateFormInput> = {
  contrato: {
    name: "Contrato de honorários",
    description: "Ponto de partida: revise as cláusulas e complete valores antes de usar.",
    category: "CONTRATO",
    active: true,
    body: `# CONTRATO DE HONORÁRIOS ADVOCATÍCIOS

CONTRATANTE: {{cliente.nome}}, CPF/CNPJ {{cliente.documento}}, residente em {{cliente.endereco}}.

CONTRATADO: {{escritorio.nome}}.

1. Objeto: prestação de serviços advocatícios para ______________________.

2. Honorários: o(a) CONTRATANTE pagará R$ ____________, da seguinte forma: ______________________.

3. Despesas: custas, taxas, perícias e demais despesas do processo são pagas pelo(a) CONTRATANTE.

4. Rescisão: qualquer das partes pode encerrar o contrato por escrito, sendo devidos os honorários pelo trabalho já realizado.

5. Foro: fica eleito o foro de ______________________.

{{data.hoje_extenso}}.

_________________________________
{{cliente.nome}}

_________________________________
{{escritorio.nome}}`,
  },
  procuracao: {
    name: "Procuração ad judicia",
    description: "Ponto de partida: revise os poderes antes de usar.",
    category: "PROCURACAO",
    active: true,
    body: `# PROCURAÇÃO AD JUDICIA

Pelo presente instrumento, {{cliente.nome}}, inscrito(a) sob o CPF/CNPJ {{cliente.documento}}, residente em {{cliente.endereco}}, nomeia e constitui como seu(sua) procurador(a) o(a) advogado(a) {{advogado.nome}}, do escritório {{escritorio.nome}}, com os poderes da cláusula ad judicia, para o foro em geral.

{{data.hoje_extenso}}.

_________________________________
{{cliente.nome}}`,
  },
};
