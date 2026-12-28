import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";

/**
 * Idempotência das escritas do gateway (tabela agent_idempotency, chave única por escritório).
 * Prioridade da chave: natural (CNJ, CPF/CNPJ… — vale para o escritório todo) > chave do modelo (por pessoa e conexão)
 * > hash dos argumentos (por pessoa, janela curta). A mesma chave com outros argumentos é conflito, nunca reexecução.
 */

export const MODEL_KEY = /^[A-Za-z0-9_-]{12,120}$/;

export type StoredResult = { ok: boolean; text: string; data?: unknown; status?: number; code?: string; proposalId?: string | null };

export type Claim =
  | { kind: "fresh" }
  | { kind: "replay"; result: StoredResult }
  | { kind: "conflict" }
  | { kind: "in_progress" }
  | { kind: "unknown" };

const canonical = (value: unknown) =>
  JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

export const requestHash = (tool: string, args: unknown) => createHash("sha256").update(canonical([tool, args ?? {}])).digest("hex");

export type KeyInput = { tool: string; args: unknown; userId: string; channel: string; principalId: string; natural: string | null; modelKey?: string | null };

export function deriveKey(i: KeyInput): string {
  if (i.natural) return `nat:${i.tool}:${i.natural}`;
  if (i.modelKey) return `usr:${i.userId}:${i.channel}:${i.principalId}:key:${i.modelKey}`;
  return `usr:${i.userId}:args:${requestHash(i.tool, i.args)}`;
}

const DAY = 86_400_000;
/** Depois desta janela uma chave pode ser reutilizada (ex.: o processo foi excluído e precisa ser recadastrado). */
const windowFor = (key: string) => (key.includes(":args:") ? DAY : 30 * DAY);
const RUNNING_TIMEOUT = 30 * 60_000;

type Row = { request_hash: string; state: string; result: StoredResult | null; created_at: Date };

/** Uma proposta recusada ou expirada não deve travar a mesma operação para sempre. */
async function proposalClosed(orgId: string, proposalId: string | null | undefined): Promise<boolean> {
  if (!proposalId) return false;
  const p = await db.aiProposal.findFirst({ where: { id: proposalId, organizationId: orgId }, select: { status: true, expiresAt: true } });
  return !p || p.status === "REJECTED" || p.status === "EXPIRED" || (p.status === "PENDING" && p.expiresAt < new Date());
}

export async function claim(orgId: string, userId: string, key: string, hash: string, traceId: string): Promise<Claim> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await db.$executeRaw`INSERT INTO agent_idempotency (organization_id, key, user_id, request_hash, state, trace_id)
      VALUES (${orgId}::uuid, ${key}, ${userId}::uuid, ${hash}, 'RUNNING', ${traceId}::uuid) ON CONFLICT DO NOTHING`;
    if (inserted) return { kind: "fresh" };
    const [prior] = await db.$queryRaw<Row[]>`SELECT request_hash, state, result, created_at FROM agent_idempotency
      WHERE organization_id = ${orgId}::uuid AND key = ${key}`;
    if (!prior) continue; // apagada entre as duas consultas: tenta inserir de novo
    const age = Date.now() - new Date(prior.created_at).getTime();
    // Uma escrita do gateway só cria PROPOSTA (rascunho): repetir após um resultado incerto não grava dado real.
    const reclaimable =
      age > windowFor(key) ||
      (prior.state !== "DONE" && age > RUNNING_TIMEOUT) ||
      (prior.state === "DONE" && (await proposalClosed(orgId, prior.result?.proposalId)));
    if (reclaimable) {
      await db.$executeRaw`DELETE FROM agent_idempotency WHERE organization_id = ${orgId}::uuid AND key = ${key} AND created_at = ${prior.created_at}`;
      continue;
    }
    if (prior.request_hash !== hash) return { kind: "conflict" };
    if (prior.state === "DONE" && prior.result) return { kind: "replay", result: prior.result };
    if (prior.state === "RUNNING" && age < RUNNING_TIMEOUT) return { kind: "in_progress" };
    return { kind: "unknown" };
  }
  return { kind: "in_progress" };
}

export async function settle(orgId: string, key: string, state: "DONE" | "UNKNOWN", result: StoredResult | null) {
  await db.$executeRaw`UPDATE agent_idempotency SET state = ${state}, result = ${result ? JSON.stringify(result) : null}::jsonb
    WHERE organization_id = ${orgId}::uuid AND key = ${key}`;
}
