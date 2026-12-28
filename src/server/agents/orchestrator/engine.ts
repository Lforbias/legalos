import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { rejectProposal } from "@/server/services/rute-proposal.service";
import { assertRuteOn } from "@/server/services/rute-settings.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { executeSectorTool } from "../gateway/executor";
import { gatewayScopes } from "../registry/sector-registry";
import type { GatewayChannel, GatewaySession } from "../registry/types";
import { readPath, referencedPaths, resolveArgs, UnresolvedRefError, validatePlan, type PlanState, type StepState } from "./plan";

/**
 * Orquestrador sequencial (Fase 2). Determinístico: nenhuma chamada a modelo de IA aqui.
 * plano validado → executa etapas prontas em ordem → escrita vira proposta e a cadeia ESPERA (checkpoint)
 * → aprovação/recusa da proposta retoma o run → fim quando toda etapa termina.
 * Cada etapa passa pelo executor do gateway (RBAC, idempotência, trace, LGPD). O run executa sempre
 * com as permissões de QUEM o iniciou, revalidadas a cada retomada.
 */

const LEASE_MS = 5 * 60_000;
const TERMINAL = new Set(["DONE", "FAILED", "CANCELED"]);
const STEP_DONE = new Set(["DONE"]);
const STEP_DEAD = new Set(["FAILED", "SKIPPED", "CANCELED"]);
const META = { ipAddress: null, userAgent: "agent-orchestrator", correlationId: null };

export type RunStepView = Pick<StepState, "id" | "label" | "setor" | "tool" | "policy" | "status"> & { proposalId: string | null; resultId: string | null; error: { code: string; message: string } | null };
export type RunView = { id: string; goal: string | null; state: string; summary: string | null; channel: string; createdAt: Date; updatedAt: Date; steps: RunStepView[] };

const asPlan = (v: unknown) => v as PlanState;
const toJson = (p: PlanState) => p as unknown as Prisma.InputJsonValue;
const ruteFeature = (c: string) => (c === "MCP" || c === "API" ? "mcp" : "assistant") as "mcp" | "assistant";

function view(run: { id: string; goal: string | null; state: string; summary: string | null; channel: string; createdAt: Date; updatedAt: Date; plan: unknown }): RunView {
  const plan = run.plan ? asPlan(run.plan) : null;
  return {
    id: run.id, goal: run.goal, state: run.state, summary: run.summary, channel: run.channel, createdAt: run.createdAt, updatedAt: run.updatedAt,
    steps: (plan?.steps ?? []).map((s) => ({ id: s.id, label: s.label, setor: s.setor, tool: s.tool, policy: s.policy, status: s.status, proposalId: s.proposalId ?? null, resultId: s.resultId ?? null, error: s.error ?? null })),
  };
}

const RUN_SELECT = { id: true, goal: true, state: true, summary: true, channel: true, createdAt: true, updatedAt: true, plan: true } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadOwned(ctx: Pick<TenantContext, "organizationId" | "userId">, runId: string) {
  if (!UUID.test(runId)) throw new NotFoundError("Execução não encontrada.");
  const run = await db.agentRun.findFirst({ where: { id: runId, organizationId: ctx.organizationId, userId: ctx.userId, plan: { not: Prisma.DbNull } }, select: { ...RUN_SELECT, scopes: true, connection: true } });
  if (!run) throw new NotFoundError("Execução não encontrada.");
  return run;
}

export async function getRunView(ctx: TenantContext, runId: string): Promise<RunView> {
  return view(await loadOwned(ctx, runId));
}

export async function listRuns(ctx: TenantContext, limit = 15): Promise<RunView[]> {
  const rows = await db.agentRun.findMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, plan: { not: Prisma.DbNull } }, orderBy: { createdAt: "desc" }, take: limit, select: RUN_SELECT });
  return rows.map(view);
}

/** Cria (ou completa, quando veio do planejador) o run com o plano validado e começa a executar. */
export async function startPlannedRun(session: GatewaySession, planInput: unknown, opts: { runId?: string } = {}): Promise<RunView> {
  const plan = validatePlan(session, planInput);
  const scopes = [...gatewayScopes(session)];
  let runId = opts.runId;
  if (runId) {
    const updated = await db.agentRun.updateMany({ where: { id: runId, organizationId: session.tenant.organizationId, userId: session.tenant.userId, state: "PLANNING" }, data: { plan: toJson(plan), goal: plan.goal, state: "OPEN", scopes } });
    if (updated.count !== 1) throw new ConflictError("Esta execução não está mais em planejamento.");
  } else {
    runId = (await db.agentRun.create({
      data: { organizationId: session.tenant.organizationId, userId: session.tenant.userId, channel: session.channel, connection: session.connection, goal: plan.goal, plan: toJson(plan), scopes, state: "OPEN" },
      select: { id: true },
    })).id;
  }
  return advanceRun(session, runId);
}

/** Pega a vez de executar (lease). Só um processo avança um run por vez; lease travado expira em 5 minutos. */
async function claimLease(session: GatewaySession, runId: string): Promise<boolean> {
  const r = await db.agentRun.updateMany({
    where: {
      id: runId, organizationId: session.tenant.organizationId, userId: session.tenant.userId, plan: { not: Prisma.DbNull },
      OR: [{ state: { in: ["OPEN", "WAITING_APPROVAL"] } }, { state: "RUNNING", updatedAt: { lt: new Date(Date.now() - LEASE_MS) } }],
    },
    data: { state: "RUNNING" },
  });
  return r.count === 1;
}

/** Atualiza etapas que esperam aprovação a partir da situação real da proposta. */
async function refreshWaiting(orgId: string, plan: PlanState) {
  const waiting = plan.steps.filter((s) => s.status === "WAITING_APPROVAL" && s.proposalId);
  if (!waiting.length) return;
  const rows = await db.aiProposal.findMany({ where: { organizationId: orgId, id: { in: waiting.map((s) => s.proposalId!) } }, select: { id: true, status: true, resultId: true, expiresAt: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const s of waiting) {
    const p = byId.get(s.proposalId!);
    if (!p) { s.status = "FAILED"; s.error = { code: "proposal_missing", message: "A proposta não existe mais." }; continue; }
    if (p.status === "APPROVED" && p.resultId) { s.status = "DONE"; s.resultId = p.resultId; continue; }
    if (p.status === "REJECTED") { s.status = "FAILED"; s.error = { code: "proposal_rejected", message: "A proposta foi recusada." }; continue; }
    if (p.status === "EXPIRED" || (p.status === "PENDING" && p.expiresAt < new Date())) { s.status = "FAILED"; s.error = { code: "proposal_expired", message: "A proposta expirou sem decisão." }; }
  }
}

/** Etapa cuja dependência falhou, foi pulada ou cancelada não executa. */
function propagateSkips(plan: PlanState): boolean {
  let changed = false;
  for (const s of plan.steps) {
    if (s.status !== "PENDING") continue;
    const dead = s.dependsOn.find((d) => STEP_DEAD.has(plan.steps.find((x) => x.id === d)?.status ?? ""));
    if (dead) { s.status = "SKIPPED"; s.error = { code: "dependency_failed", message: `Não executada porque ${dead} não foi concluída.` }; changed = true; }
  }
  return changed;
}

const nextReady = (plan: PlanState) => plan.steps.find((s) => s.status === "PENDING" && s.dependsOn.every((d) => STEP_DONE.has(plan.steps.find((x) => x.id === d)?.status ?? "")));

async function runStep(session: GatewaySession, runId: string, plan: PlanState, step: StepState) {
  let args: Record<string, unknown>;
  try {
    args = resolveArgs(plan, step.args) as Record<string, unknown>;
  } catch (e) {
    if (!(e instanceof UnresolvedRefError)) throw e;
    step.status = "FAILED";
    step.error = { code: "ref_unresolved", message: e.message };
    return;
  }
  const r = await executeSectorTool(session, {
    sector: step.setor, tool: step.tool, args, traceId: runId, planStep: step.id,
    // Chave por etapa do run: reexecutar a mesma etapa não duplica; outro run com os mesmos dados não colide.
    idempotencyKey: step.policy === "stage_for_approval" ? `run_${runId}_${step.id}` : undefined,
  });
  if (r.status === "ERROR") {
    step.status = "FAILED";
    step.error = { code: r.code ?? "error", message: r.text.replace(/^DADOS DO LEGALOS[^\n]*\n/, "").slice(0, 400) };
    return;
  }
  if (step.policy === "stage_for_approval") {
    step.proposalId = r.ids.proposalId ?? null;
    step.status = step.proposalId ? "WAITING_APPROVAL" : "FAILED";
    if (!step.proposalId) step.error = { code: "proposal_missing", message: "A escrita não devolveu proposta." };
    return;
  }
  const outputs: Record<string, unknown> = {};
  for (const path of referencedPaths(plan, step.id)) outputs[path] = path.startsWith("ids.") ? r.ids[path.slice(4)] : readPath(r.data, path);
  step.outputs = outputs;
  step.status = "DONE";
}

function finalState(plan: PlanState): { state: string; summary: string } {
  const count = (st: string) => plan.steps.filter((s) => s.status === st).length;
  const waiting = count("WAITING_APPROVAL");
  const done = count("DONE");
  const failed = count("FAILED") + count("SKIPPED");
  if (waiting) return { state: "WAITING_APPROVAL", summary: `${done} de ${plan.steps.length} etapas concluídas; ${waiting} aguardando aprovação em RUTE → Propostas.` };
  if (plan.steps.some((s) => s.status === "PENDING")) return { state: "WAITING_APPROVAL", summary: "Etapas pendentes aguardando condições." };
  if (failed) return { state: "FAILED", summary: `${done} de ${plan.steps.length} etapas concluídas; ${failed} não concluídas.` };
  return { state: "DONE", summary: `Todas as ${plan.steps.length} etapas concluídas.` };
}

/** Avança o run até a próxima espera (ou até o fim). Seguro para chamar de novo a qualquer momento. */
export async function advanceRun(session: GatewaySession, runId: string): Promise<RunView> {
  try {
    await assertRuteOn(session.tenant.organizationId, ruteFeature(session.channel));
  } catch (e) {
    // RUTE desligada ou parada de emergência: o run fica como está, nada é executado.
    if (e instanceof ConflictError) return { ...(await getRunView(session.tenant, runId)), summary: e.message };
    throw e;
  }
  if (!(await claimLease(session, runId))) return getRunView(session.tenant, runId);
  const plan = asPlan((await loadOwned(session.tenant, runId)).plan);
  try {
    for (let guard = 0; guard < 40; guard++) {
      await refreshWaiting(session.tenant.organizationId, plan);
      propagateSkips(plan);
      const step = nextReady(plan);
      if (!step) break;
      await runStep(session, runId, plan, step);
      // Persistir a cada etapa: se o processo cair, a retomada não repete o que já foi feito.
      await db.agentRun.updateMany({ where: { id: runId, state: "RUNNING" }, data: { plan: toJson(plan) } });
      const current = await db.agentRun.findUnique({ where: { id: runId }, select: { state: true } });
      if (current?.state !== "RUNNING") return getRunView(session.tenant, runId); // cancelado durante a execução
    }
    const f = finalState(plan);
    await db.agentRun.updateMany({ where: { id: runId, state: "RUNNING" }, data: { plan: toJson(plan), state: f.state, summary: f.summary } });
  } catch (e) {
    logger.error("agent.run_failed", { runId, error: e instanceof Error ? e.message : String(e) });
    await db.agentRun.updateMany({ where: { id: runId, state: "RUNNING" }, data: { plan: toJson(plan), state: "FAILED", summary: "Falha inesperada ao executar. Os passos já feitos estão no histórico." } });
  }
  return getRunView(session.tenant, runId);
}

export function sessionForRun(tenant: TenantContext, run: { id: string; channel: string; connection: string | null; scopes: string[] }): GatewaySession {
  return {
    tenant, channel: run.channel as GatewayChannel, connection: run.connection, provider: run.channel === "MCP" ? "MCP" : "RUTE", principalId: `run:${run.id}`,
    scopes: new Set(run.scopes.filter((s): s is "read" | "propose" => s === "read" || s === "propose")),
  };
}

/** Chamado depois que uma proposta é aprovada ou recusada: retoma o run que a criou, com as permissões do dono do run. */
export async function resumeFromProposal(organizationId: string, proposalId: string): Promise<void> {
  const p = await db.aiProposal.findFirst({ where: { id: proposalId, organizationId }, select: { traceId: true } });
  if (!p?.traceId) return;
  const run = await db.agentRun.findFirst({ where: { id: p.traceId, organizationId, state: "WAITING_APPROVAL", plan: { not: Prisma.DbNull } }, select: { id: true, userId: true, channel: true, connection: true, scopes: true } });
  if (!run) return;
  const tenant = await resolveTenantContext(run.userId, organizationId, META);
  if (!tenant) {
    await db.agentRun.updateMany({ where: { id: run.id, state: "WAITING_APPROVAL" }, data: { state: "FAILED", summary: "Quem iniciou a execução não tem mais acesso ao escritório." } });
    return;
  }
  await advanceRun(sessionForRun(tenant, run), run.id);
}

/** Cancela o run e recusa as propostas dele que ainda aguardam decisão. */
export async function cancelRun(ctx: TenantContext, runId: string): Promise<RunView> {
  const run = await loadOwned(ctx, runId);
  if (TERMINAL.has(run.state)) throw new ConflictError("Esta execução já terminou.");
  const plan = asPlan(run.plan);
  const updated = await db.agentRun.updateMany({ where: { id: runId, state: { in: ["OPEN", "PLANNING", "RUNNING", "WAITING_APPROVAL"] } }, data: { state: "CANCELED", summary: "Cancelada por quem iniciou." } });
  if (updated.count !== 1) throw new ConflictError("Esta execução já terminou.");
  for (const s of plan.steps) {
    if (s.status === "WAITING_APPROVAL" && s.proposalId) await rejectProposal(ctx, s.proposalId, "Execução do agente cancelada.").catch(() => undefined);
    if (s.status === "PENDING" || s.status === "WAITING_APPROVAL") s.status = "CANCELED";
  }
  await db.agentRun.update({ where: { id: runId }, data: { plan: toJson(plan) } });
  return getRunView(ctx, runId);
}
