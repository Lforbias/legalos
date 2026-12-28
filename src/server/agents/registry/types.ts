import type { PermissionKey } from "@/lib/permissions/catalog";
import type { TenantContext } from "@/server/context";

/**
 * MCP Central (gateway de agentes) — tipos do registro por setor.
 * O registro NÃO tem regra de negócio: ele agrupa e classifica as ferramentas do catálogo da RUTE
 * (rute-tools.service), que continua sendo o único ponto de execução, com todas as travas.
 */

export const SECTOR_KEYS = [
  "fundacao_admin",
  "clientes_partes",
  "processos_casos",
  "prazos_tarefas_agenda",
  "documentos_modelos",
  "financeiro_honorarios",
  "comercial_crm",
  "atendimento_whatsapp",
  "portal_cliente",
  "gestao_controladoria",
  "automacoes_workflows",
  "ia_rute",
  "cowork",
  "tribunais_monitoramento",
  "importacao_integracoes",
  "calculos_juridicos",
  "portal_publico",
  "infra_seguranca",
  "jurimetria",
] as const;
export type SectorKey = (typeof SECTOR_KEYS)[number];

/** auto: lê, analisa ou sugere sem travar a cadeia. stage_for_approval: grava um rascunho PENDING que uma pessoa confirma. */
export type Policy = "auto" | "stage_for_approval";
export type ToolKind = "read" | "analyze" | "write";
export type Risk = "LOW" | "HIGH";

export type SectorDefinition = {
  key: SectorKey;
  label: string;
  /** 1–2 linhas: é o que o modelo vê no Nível 1 para decidir se abre o setor. */
  description: string;
};

export type JsonObjectSchema = { type: "object"; properties: Record<string, unknown>; required?: string[] };

/** Visão de uma ferramenta dentro de um setor, já filtrada pelas permissões de quem está na sessão. */
export type SectorTool = {
  sector: SectorKey;
  name: string;
  title: string;
  description: string;
  policy: Policy;
  kind: ToolKind;
  risk: Risk;
  permission: PermissionKey;
  inputSchema: JsonObjectSchema;
};

export type GatewayChannel = "ASSISTANT" | "MCP" | "API" | "AGENT";

/**
 * Sessão do gateway. Montada SEMPRE no servidor (cookie de sessão, token OAuth ou chave de API).
 * Nada aqui vem dos argumentos preenchidos pelo modelo.
 */
export type GatewaySession = {
  tenant: TenantContext;
  channel: GatewayChannel;
  /** Nome legível da conexão (ex.: "Claude.ai", "Chave: integração"). */
  connection: string | null;
  /** Provedor do modelo, só para o relatório de envio (LGPD). */
  provider: string;
  /** Quem autenticou (id do token/chave, ou "session" no app). Isola chaves de idempotência fornecidas pelo modelo. */
  principalId: string;
  /** Escopos concedidos à conexão. O gateway nunca usa "execute" (gravação sem aprovação). */
  scopes: ReadonlySet<"read" | "propose" | "execute">;
};
