import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { KINDS } from "@/server/services/rute-proposal.service";
import { toolList, type ToolDef, type ToolScope } from "@/server/services/rute-tools.service";
import { GATEWAY_EXCLUDED, SECTORS, TOOL_SECTOR } from "./sectors";
import { SECTOR_KEYS, type GatewaySession, type SectorKey, type SectorTool } from "./types";

/**
 * SectorRegistry — visão por setor do catálogo único da RUTE.
 * Filtra sempre pela sessão: permissão do perfil, escopos da conexão e disponibilidade do módulo.
 * Um setor sem nenhuma ferramenta visível para a pessoa não aparece.
 */

/** O gateway só trabalha com leitura (auto) e proposta (stage_for_approval). "execute" grava sem aprovação e fica fora. */
export function gatewayScopes(session: Pick<GatewaySession, "scopes">): Set<ToolScope> {
  const out = new Set<ToolScope>();
  if (session.scopes.has("read")) out.add("read");
  if (session.scopes.has("propose")) out.add("propose");
  return out;
}

export const isSectorKey = (v: unknown): v is SectorKey => typeof v === "string" && (SECTOR_KEYS as readonly string[]).includes(v);

function toSectorTool(def: ToolDef, sector: SectorKey): SectorTool {
  const staged = def.scope === "propose";
  const risk = def.proposalKind ? KINDS[def.proposalKind].risk : "LOW";
  return {
    sector,
    name: def.name,
    title: def.title,
    description: def.description,
    policy: staged ? "stage_for_approval" : "auto",
    kind: staged ? "write" : "read",
    risk,
    permission: def.permission,
    inputSchema: def.input,
  };
}

/** Todas as ferramentas visíveis à pessoa, por setor. Ferramentas sem setor mapeado não são expostas. */
function visibleTools(ctx: TenantContext, scopes: ReadonlySet<ToolScope>): SectorTool[] {
  const out: SectorTool[] = [];
  for (const def of toolList(ctx, scopes)) {
    if (def.scope === "execute" || GATEWAY_EXCLUDED.has(def.name)) continue;
    const sector = TOOL_SECTOR[def.name];
    if (!sector) continue;
    out.push(toSectorTool(def, sector));
  }
  return out;
}

export type SectorSummary = { key: SectorKey; label: string; description: string; tools: number; writes: number };

export function listSectors(session: GatewaySession): SectorSummary[] {
  const tools = visibleTools(session.tenant, gatewayScopes(session));
  return SECTORS.map((s) => {
    const mine = tools.filter((t) => t.sector === s.key);
    return { key: s.key, label: s.label, description: s.description, tools: mine.length, writes: mine.filter((t) => t.policy === "stage_for_approval").length };
  }).filter((s) => s.tools > 0);
}

export function listSectorTools(session: GatewaySession, sector: SectorKey): SectorTool[] {
  const tools = visibleTools(session.tenant, gatewayScopes(session)).filter((t) => t.sector === sector);
  // Mesma resposta para "setor inexistente" e "setor sem acesso": não revela o que a pessoa não pode usar.
  if (tools.length === 0) throw new NotFoundError("Setor indisponível para esta pessoa ou conexão.");
  return tools;
}

/** Resolve (setor, ferramenta) e confere que a ferramenta pertence ao setor informado. */
export function resolveSectorTool(session: GatewaySession, sector: SectorKey, name: string): SectorTool {
  if (TOOL_SECTOR[name] && TOOL_SECTOR[name] !== sector) throw new NotFoundError(`A ferramenta ${name} não pertence ao setor ${sector}.`);
  const tool = visibleTools(session.tenant, gatewayScopes(session)).find((t) => t.name === name && t.sector === sector);
  if (!tool) throw new ForbiddenError("Ferramenta indisponível para esta pessoa ou conexão.");
  return tool;
}
