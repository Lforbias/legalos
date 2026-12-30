import type { categories } from "@/lib/audience/policy";

/**
 * Lista FECHADA de temas. Não existe texto livre: o DJEN procura a frase no teor, e texto livre viraria busca por nome de parte ou CPF.
 */
export type Tema = { slug: string; rotulo: string; area: (typeof categories)[number]; frase: string };

export const TEMAS: readonly Tema[] = [
  { slug: "aposentadoria-especial", rotulo: "Aposentadoria especial", area: "Previdenciário", frase: "aposentadoria especial" },
  { slug: "auxilio-por-incapacidade", rotulo: "Auxílio por incapacidade", area: "Previdenciário", frase: "auxílio por incapacidade temporária" },
  { slug: "bpc-loas", rotulo: "BPC/LOAS", area: "Previdenciário", frase: "benefício de prestação continuada" },
  { slug: "horas-extras", rotulo: "Horas extras", area: "Trabalhista", frase: "horas extras" },
  { slug: "vinculo-de-emprego", rotulo: "Vínculo de emprego", area: "Trabalhista", frase: "vínculo de emprego" },
  { slug: "rescisao-indireta", rotulo: "Rescisão indireta", area: "Trabalhista", frase: "rescisão indireta" },
  { slug: "insalubridade", rotulo: "Adicional de insalubridade", area: "Trabalhista", frase: "adicional de insalubridade" },
  { slug: "negativacao-indevida", rotulo: "Negativação indevida", area: "Consumidor", frase: "negativação indevida" },
  { slug: "emprestimo-nao-contratado", rotulo: "Empréstimo não contratado", area: "Consumidor", frase: "empréstimo não contratado" },
  { slug: "atraso-de-voo", rotulo: "Atraso de voo", area: "Consumidor", frase: "atraso de voo" },
  { slug: "plano-de-saude", rotulo: "Negativa de plano de saúde", area: "Consumidor", frase: "negativa de cobertura" },
  { slug: "despejo", rotulo: "Despejo por falta de pagamento", area: "Civil", frase: "despejo por falta de pagamento" },
  { slug: "usucapiao", rotulo: "Usucapião", area: "Civil", frase: "usucapião" },
  { slug: "busca-e-apreensao", rotulo: "Busca e apreensão de veículo", area: "Civil", frase: "busca e apreensão do veículo" },
  { slug: "execucao-fiscal", rotulo: "Prescrição em execução fiscal", area: "Tributário", frase: "prescrição intercorrente" },
];

export const temaPorSlug = (slug: string) => TEMAS.find((t) => t.slug === slug) ?? null;

/** Filtro de tribunal das decisões. */
export const TRIBUNAIS_DECISOES: readonly string[] = [
  "TJSP", "TJRJ", "TJMG", "TJRS", "TJPR", "TJSC", "TJBA", "TJPE", "TJCE", "TJGO", "TJDFT",
  "TRF1", "TRF2", "TRF3", "TRF4", "TRF5", "TRF6",
  "TRT1", "TRT2", "TRT3", "TRT4", "TRT5", "TRT15",
  "STJ",
];
