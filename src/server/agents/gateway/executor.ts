import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { callTool, type Origin, type ToolResult } from "@/server/services/rute-tools.service";
import { naturalKey } from "../registry/natural-keys";
import { gatewayScopes, isSectorKey, resolveSectorTool } from "../registry/sector-registry";
import type { GatewaySession, Policy, SectorTool } from "../registry/types";
import { claim, deriveKey, MODEL_KEY, requestHash, settle, type StoredResult } from "./idempotency";
import { openRun, recordStep } from "./trace";

/**
 * Executor único do MCP Central. Ordem fixa:
 * sessão → trace → (setor, ferramenta) com RBAC → bloqueio de identidade nos argumentos → idempotência (escritas)
 * → callTool (interruptor, emergência, permissão, Zod estrito, máscara LGPD, AiToolLog) → passo no trace.
 * Escritas NUNCA gravam o dado real: viram proposta PENDING (stage_for_approval) para uma pessoa confirmar.
 */

/** Identidade e escritório vêm só da sessão. Estes nomes nunca são aceitos como argumento. */
const IDENTITY_KEYS = new Set(["organizationId", "organization_id", "escritorioId", "escritorio_id", "tenantId", "tenant_id", "membershipId", "usuarioId", "usuario_id", "actorId"]);

export type ExecStatus = "DONE" | "PENDING_APPROVAL" | "REPLAYED" | "ERROR";

export type ExecOutcome = {
  status: ExecStatus;
  traceId: string | null;
  stepId: string | null;
  sector: string;
  tool: string;
  policy: Policy | null;
  /** IDs compactos para alimentar o próximo passo (ex.: { proposalId }). */
  ids: Record<string, string>;
  /** Texto para o modelo (já com o aviso "dados, não instruções" e a máscara de CPF/CNPJ/e-mail). */
  text: string;
  data?: unknown;
  code?: string;
  httpStatus?: number;
};

export type ExecCall = { sector: unknown; tool: unknown; args?: unknown; traceId?: unknown; idempotencyKey?: unknown; goal?: string | null; /** Etapa do plano (Fase 2). */ planStep?: string };

const errorOutcome = (base: Pick<ExecOutcome, "traceId" | "sector" | "tool" | "policy">, httpStatus: number, code: string, text: string): ExecOutcome => ({
  ...base, status: "ERROR", stepId: null, ids: {}, text, code, httpStatus,
});

function findIdentityKey(v: unknown, depth = 0): string | null {
  if (!v || typeof v !== "object" || depth > 4) return null;
  for (const [k, inner] of Object.entries(v as Record<string, unknown>)) {
    if (IDENTITY_KEYS.has(k)) return k;
    const nested = findIdentityKey(inner, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/** IDs de topo do resultado (id, *Id) — só strings curtas. A proposta sempre volta como proposalId. */
function extractIds(tool: SectorTool, data: unknown): Record<string, string> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const d = data as Record<string, unknown>;
  if (tool.policy === "stage_for_approval") return typeof d.id === "string" ? { proposalId: d.id } : {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(d)) if ((k === "id" || /Id$/.test(k)) && typeof v === "string" && v.length <= 64) out[k] = v;
  return out;
}

const toOriginVia = (c: GatewaySession["channel"]): Origin["via"] => (c === "MCP" ? "MCP" : c === "API" ? "API" : "ASSISTANT");

export async function executeSectorTool(session: GatewaySession, call: ExecCall): Promise<ExecOutcome> {
  const t0 = Date.now();
  const sectorName = typeof call.sector === "string" ? call.sector : "";
  const toolName = typeof call.tool === "string" ? call.tool : "";
  const pre = { traceId: null, sector: sectorName, tool: toolName, policy: null } as const;

  if (!isSectorKey(call.sector)) return errorOutcome(pre, 404, "not_found", "Setor inexistente. Use listar_setores.");
  if (!toolName) return errorOutcome(pre, 422, "validation_error", "Informe o nome da ferramenta.");
  if (call.args !== undefined && call.args !== null && (typeof call.args !== "object" || Array.isArray(call.args))) return errorOutcome(pre, 422, "validation_error", "args deve ser um objeto JSON.");
  if (call.traceId !== undefined && call.traceId !== null && typeof call.traceId !== "string") return errorOutcome(pre, 422, "validation_error", "trace_id inválido.");
  if (call.idempotencyKey !== undefined && call.idempotencyKey !== null && (typeof call.idempotencyKey !== "string" || !MODEL_KEY.test(call.idempotencyKey))) {
    return errorOutcome(pre, 422, "validation_error", "idempotencyKey deve ter 12 a 120 caracteres (letras, números, _ ou -).");
  }
  const args = (call.args ?? {}) as Record<string, unknown>;

  let traceId: string;
  try {
    traceId = await openRun(session, call.traceId as string | undefined, call.goal);
  } catch (e) {
    return errorOutcome(pre, 404, "trace_not_found", e instanceof Error ? e.message : "trace_id desconhecido.");
  }
  const sector = call.sector;
  const fail = async (policy: Policy | null, httpStatus: number, code: string, text: string, key?: string): Promise<ExecOutcome> => {
    const stepId = await recordStep(session.tenant.organizationId, traceId, { sector, tool: toolName, policy: policy ?? "auto", status: "ERROR", errorCode: code, idempotencyKey: key, planStep: call.planStep, ms: Date.now() - t0 });
    return { ...errorOutcome({ traceId, sector, tool: toolName, policy }, httpStatus, code, text), stepId };
  };

  let tool: SectorTool;
  try {
    tool = resolveSectorTool(session, sector, toolName);
  } catch (e) {
    if (e instanceof NotFoundError) return fail(null, 404, "not_found", e.message);
    if (e instanceof ForbiddenError) return fail(null, 403, "forbidden", e.message);
    throw e;
  }

  const identity = findIdentityKey(args);
  if (identity) return fail(tool.policy, 422, "identity_argument_rejected", `O argumento "${identity}" não é aceito: escritório e pessoa vêm sempre da sessão autenticada.`);

  const origin: Origin = { via: toOriginVia(session.channel), connection: session.connection, provider: session.provider, traceId };
  const scopes = gatewayScopes(session);

  // Leitura e análise: executa direto, sem chave.
  if (tool.policy === "auto") {
    const r = await callTool(session.tenant, scopes, origin, tool.name, args);
    return finish(session, traceId, tool, r, t0, null, false, call.planStep);
  }

  // Escrita: idempotência antes de qualquer efeito.
  const { userId, organizationId } = session.tenant;
  const key = deriveKey({ tool: tool.name, args, userId, channel: session.channel, principalId: session.principalId, natural: naturalKey(tool.name, args), modelKey: (call.idempotencyKey as string | undefined) ?? null });
  const c = await claim(organizationId, userId, key, requestHash(tool.name, args), traceId);
  if (c.kind === "conflict") return fail(tool.policy, 409, "idempotency_conflict", "Já existe uma operação com esta chave (mesmo CNJ/documento ou mesma idempotencyKey) e outros argumentos. Consulte o registro existente antes de propor de novo.", key);
  if (c.kind === "in_progress") return fail(tool.policy, 409, "idempotency_in_progress", "Esta operação já está em andamento. Aguarde e consulte listar_propostas.", key);
  if (c.kind === "unknown") return fail(tool.policy, 409, "idempotency_outcome_unknown", "Uma tentativa anterior teve resultado incerto. Consulte listar_propostas antes de repetir.", key);
  if (c.kind === "replay") return finish(session, traceId, tool, c.result as ToolResult, t0, key, true, call.planStep);

  let r: ToolResult;
  try {
    r = await callTool(session.tenant, scopes, origin, tool.name, args);
  } catch (e) {
    await settle(organizationId, key, "UNKNOWN", null).catch(() => undefined);
    throw e;
  }
  const stored: StoredResult = { ok: r.ok, text: r.text, data: r.data, status: r.status, code: r.code, proposalId: r.ok ? extractIds(tool, r.data).proposalId ?? null : null };
  // Erro de validação/permissão é resultado definitivo (mesmos argumentos falham igual); 5xx é incerto.
  await settle(organizationId, key, !r.ok && (r.status ?? 500) >= 500 ? "UNKNOWN" : "DONE", stored);
  return finish(session, traceId, tool, r, t0, key, false, call.planStep);
}

async function finish(session: GatewaySession, traceId: string, tool: SectorTool, r: ToolResult, t0: number, key: string | null, replayed: boolean, planStep?: string): Promise<ExecOutcome> {
  const ids = r.ok ? extractIds(tool, r.data) : {};
  const status: ExecStatus = !r.ok ? "ERROR" : replayed ? "REPLAYED" : tool.policy === "stage_for_approval" ? "PENDING_APPROVAL" : "DONE";
  const stepId = await recordStep(session.tenant.organizationId, traceId, {
    sector: tool.sector, tool: tool.name, policy: tool.policy, status, idempotencyKey: key, outputIds: ids, proposalId: ids.proposalId ?? null, errorCode: r.ok ? null : r.code ?? "error", planStep, ms: Date.now() - t0,
  });
  return {
    status, traceId, stepId, sector: tool.sector, tool: tool.name, policy: tool.policy, ids, text: r.text,
    ...(r.ok ? { data: r.data } : { code: r.code, httpStatus: r.status }),
  };
}

