/** LegalOS Busca (consulta pública): tipos compartilhados. Contrato em docs/legalos-busca/contrato.md. */
import type { Tema } from "./temas";

export type CodigoFalha =
  | "DESLIGADA" // interruptor desligado
  | "ENTRADA_INVALIDA"
  | "LIMITE" // limite de consultas do visitante ou do site
  | "FONTE_PAUSADA" // houve 403/429 há pouco: não chamamos o DJEN
  | "FONTE_BLOQUEOU" // 403/429 agora
  | "FONTE_INDISPONIVEL"
  | "REMOVIDO"; // item suprimido pelo canal de remoção

export type Falha = { ok: false; codigo: CodigoFalha; mensagem: string; tentarEmSeg?: number };
export type Resultado<T> = { ok: true; dados: T } | Falha;

/** Quem está consultando. Nas páginas, use `visitante()` de "@/server/busca/visitor". */
export type Visitante = { ip: string; comConta: boolean };

/** Período e origem de toda resposta: a tela SEMPRE mostra. */
export type Janela = {
  desde: string; // AAAA-MM-DD
  ate: string; // AAAA-MM-DD
  consultadoEm: string; // ISO
  /** A fonte tinha mais itens do que lemos, ou parte não pôde ser lida. */
  parcial: boolean;
};

export type Publicacao = {
  id: string; // id oficial no DJEN
  data: string | null;
  tribunal: string | null;
  orgao: string | null;
  classe: string | null;
  tipo: string; // "Intimação", "Sentença"...
  link: string | null; // link oficial
  /** Há texto para ler com conta pública. */
  temTeor: boolean;
  /** Sempre null sem conta pública (o serviço não envia). */
  teor: string | null;
};

export type ConsultaProcesso = Janela & {
  numero: string; // formatado
  digitos: string; // 20 dígitos
  tribunal: string | null;
  publicacoes: Publicacao[]; // mais recentes primeiro; vazio = nada publicado no período
};

export type ProcessoDaOab = {
  numero: string;
  digitos: string;
  tribunal: string | null;
  orgao: string | null;
  classe: string | null;
  ultimaData: string | null;
  publicacoes: number;
};

export type ConsultaOab = Janela & {
  uf: string;
  oab: string; // só dígitos, sem zeros à esquerda
  /** Nome informado pelo DJEN para ESTA OAB (nunca de outros destinatários). */
  advogadoNome: string | null;
  processos: ProcessoDaOab[];
};

export type ResultadoDecisao = "procedente" | "parcial" | "improcedente" | "extinto" | "acordo";

export type Decisao = Publicacao & {
  processo: string | null; // formatado
  processoDigitos: string | null;
  resultado: ResultadoDecisao | null;
  /** Até 280 caracteres do dispositivo, com CPF/CNPJ/e-mail ocultos. Aparece sem conta. */
  trecho: string | null;
};

export type ConsultaDecisoes = Janela & { tema: Tema; tribunal: string | null; decisoes: Decisao[] };

export type TipoRemocao = "processo" | "oab" | "publicacao";
/** alvo: processo = número CNJ; oab = "UF123456"; publicacao = id do DJEN. */
export type PedidoRemocao = { tipo: TipoRemocao; alvo: string; nome: string; email: string; motivo: string };
export type StatusRemocao = "pendente" | "mantida" | "recusada";
export type Remocao = PedidoRemocao & { id: string; status: StatusRemocao; criadoEm: string; decididoEm: string | null };

export type EstadoBusca = {
  /** Verdadeiro só com o interruptor ligado E os termos aprovados. */
  ativa: boolean;
  ligadaNoAdmin: boolean;
  termosAprovados: boolean;
  pausadaAte: string | null; // ISO
};

export const LIMITES = {
  /** Janelas de consulta, em dias. */
  diasProcesso: 365,
  diasOab: 30,
  diasDecisoes: 90,
  /** Cache curto, em minutos. */
  cacheMin: 15,
  cacheDecisoesMin: 60,
  paginasOab: 5,
  paginasProcesso: 2,
  paginasDecisoes: 1,
  /** Por visitante (IP). */
  porIpPorHora: 30,
  /** Total de chamadas ao DJEN pelo site: o IP é o mesmo do monitoramento dos escritórios. */
  djenPorMinuto: 20,
  pausaAposBloqueioMin: 15,
  remocoesPorIpPorHora: 3,
  /** Teto, no site todo, de pedidos pendentes que ocultam sozinhos em 24 horas. Acima disso, só depois da análise. */
  remocoesAutomaticasPorDia: 20,
  trecho: 280,
} as const;
