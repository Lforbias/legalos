import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/permissions/check";
import { isUniqueViolation } from "@/server/services/db-errors";
import type { GatewaySession, Policy, SectorKey } from "../registry/types";

/**
 * Trace de uma cadeia de passos. O id do AgentRun É o trace_id: ele vai para AgentStep, AiToolLog e AiProposal.
 * Um trace só pode ser continuado pela mesma pessoa, no mesmo escritório.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function openRun(session: GatewaySession, traceId?: string | null, goal?: string | null): Promise<string> {
  const { organizationId, userId } = session.tenant;
  if (traceId) {
    const found = UUID.test(traceId)
      ? await db.agentRun.findFirst({ where: { id: traceId, organizationId, userId }, select: { id: true } })
      : null;
    if (!found) throw new NotFoundError("trace_id desconhecido. Omita-o para começar uma nova cadeia.");
    return found.id;
  }
  const run = await db.agentRun.create({
    data: { organizationId, userId, channel: session.channel, connection: session.connection, goal: goal?.slice(0, 500) ?? null },
    select: { id: true },
  });
  return run.id;
}

export type StepRecord = {
  sector: SectorKey | string;
  tool: string;
  policy: Policy;
  status: "DONE" | "PENDING_APPROVAL" | "REPLAYED" | "ERROR";
  idempotencyKey?: string | null;
  outputIds?: Record<string, string>;
  proposalId?: string | null;
  errorCode?: string | null;
  /** Etapa do plano (Fase 2), ex.: "s2". */
  planStep?: string | null;
  ms: number;
};

/** Grava o passo com número sequencial no trace. Concorrência: a unicidade (run_id, seq) decide e tentamos de novo. */
export async function recordStep(organizationId: string, runId: string, step: StepRecord): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await db.agentStep.findFirst({ where: { runId }, orderBy: { seq: "desc" }, select: { seq: true } });
    try {
      const row = await db.agentStep.create({
        data: {
          organizationId,
          runId,
          seq: (last?.seq ?? 0) + 1,
          planStep: step.planStep ?? null,
          sector: step.sector,
          tool: step.tool.slice(0, 120),
          policy: step.policy,
          status: step.status,
          idempotencyKey: step.idempotencyKey ?? null,
          outputIds: (step.outputIds ?? undefined) as Prisma.InputJsonValue | undefined,
          proposalId: step.proposalId ?? null,
          errorCode: step.errorCode ?? null,
          ms: step.ms,
        },
        select: { id: true },
      });
      // Trace avulso (sem plano): o próprio passo marca a espera. Run com plano: quem decide o estado é o motor.
      if (step.status === "PENDING_APPROVAL") await db.agentRun.updateMany({ where: { id: runId, state: "OPEN" }, data: { state: "WAITING_APPROVAL" } });
      return row.id;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  throw new Error("agent_step_seq_contention");
}
