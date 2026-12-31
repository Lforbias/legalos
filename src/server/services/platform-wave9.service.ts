/** Admin do SaaS: requisitos do funil, limite da API, metas de rotina, visão geral pessoal, versão do agente e preço justo. */
import { isOlderVersion, median, missingForStage, OVERVIEW_SECTIONS, TEAM_SIZES } from "@/lib/admin/wave9";
import type { StageKey } from "@/lib/comercial/stages";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { JOBS, type JobKey } from "@/server/job-runs";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;

/** Só a mudança feita à mão passa por aqui; a proposta continua avançando o funil sozinha. */
export async function assertStageReady(prospectId: string, stage: StageKey) {
  const p = await db.comProspect.findFirst({ where: { id: prospectId, deletedAt: null }, select: { stage: true, nextActionAt: true, contacts: { select: { isDecisionMaker: true } } } });
  if (!p || p.stage === stage) return;
  const missing = missingForStage(stage, { contacts: p.contacts.length, decisionMakers: p.contacts.filter((c) => c.isDecisionMaker).length, hasNextAction: Boolean(p.nextActionAt) });
  if (missing) throw new ValidationError(missing);
}

export async function listApiLimits(pc: PlatformCtx) {
  await assertPlatform(pc);
  const [limits, offices] = await Promise.all([
    db.apiLimit.findMany({ include: { organization: { select: { name: true } } } }),
    db.organization.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
  ]);
  return { limits: limits.map((l) => ({ organizationId: l.organizationId, office: l.organization.name, perMinute: l.perMinute })), offices };
}
/** `perMinute` 0 volta ao limite padrão. */
export async function setApiLimit(pc: PlatformCtx, organizationId: string, perMinute: number) {
  await assertPlatform(pc);
  if (!Number.isInteger(perMinute) || perMinute < 0 || perMinute > 120) throw new ValidationError("Informe de 1 a 120 por minuto, ou 0 para voltar ao padrão.");
  if (!(await db.organization.findUnique({ where: { id: organizationId }, select: { id: true } }))) throw new NotFoundError("Escritório não encontrado.");
  if (perMinute === 0) await db.apiLimit.deleteMany({ where: { organizationId } });
  else await db.apiLimit.upsert({ where: { organizationId }, create: { organizationId, perMinute }, update: { perMinute } });
  await audit({ action: "platform.api_limit_set", organizationId, userId: pc.userId, resourceType: "organization", resourceId: organizationId, metadata: { perMinute }, meta: pc.meta });
}

const setting = async (key: string) => (await db.adminSetting.findUnique({ where: { key } }))?.value ?? null;
async function saveSetting(key: string, value: string | null) {
  if (value === null) await db.adminSetting.deleteMany({ where: { key } });
  else await db.adminSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** Sucesso de cada rotina nos últimos 30 dias contra a meta escolhida. */
export async function routineGoals(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const rows = await db.jobRun.groupBy({ by: ["job", "status"], where: { startedAt: { gte: new Date(now.getTime() - 30 * DAY) } }, _count: { _all: true } });
  const goals = new Map((await db.adminSetting.findMany({ where: { key: { startsWith: "goal:" } } })).map((s) => [s.key.slice(5), Number(s.value)]));
  return (Object.keys(JOBS) as JobKey[]).map((job) => {
    const mine = rows.filter((r) => r.job === job);
    const runs = mine.reduce((n, r) => n + r._count._all, 0);
    const failed = mine.filter((r) => r.status === "ERROR").reduce((n, r) => n + r._count._all, 0);
    const success = runs ? Math.floor(((runs - failed) / runs) * 1000) / 10 : null;
    const goal = goals.get(job) ?? null;
    return { job, label: JOBS[job].label, runs, success, goal, below: goal !== null && success !== null && success < goal };
  });
}
export async function setRoutineGoal(pc: PlatformCtx, job: string, goal: number) {
  await assertPlatform(pc);
  if (!Object.hasOwn(JOBS, job)) throw new ValidationError("Rotina desconhecida.");
  if (!Number.isFinite(goal) || goal < 0 || goal > 100) throw new ValidationError("A meta vai de 0 a 100.");
  await saveSetting(`goal:${job}`, goal === 0 ? null : String(goal));
}

export async function hiddenSections(pc: PlatformCtx): Promise<string[]> {
  await assertPlatform(pc);
  return (await setting(`overview:${pc.userId}`))?.split(",").filter(Boolean) ?? [];
}
export async function setHiddenSections(pc: PlatformCtx, hidden: string[]) {
  await assertPlatform(pc);
  const valid = hidden.filter((h) => Object.hasOwn(OVERVIEW_SECTIONS, h));
  await saveSetting(`overview:${pc.userId}`, valid.length ? valid.join(",") : null);
}

export async function agentVersions(pc: PlatformCtx) {
  await assertPlatform(pc);
  const [minimum, rows] = await Promise.all([
    setting("agent:min"),
    db.boxLabRuntime.findMany({ take: 100, orderBy: { lastHeartbeatAt: "desc" }, select: { id: true, label: true, agentVersion: true, organization: { select: { name: true } } } }),
  ]);
  return { minimum, rows: rows.map((r) => ({ id: r.id, label: r.label, office: r.organization.name, version: r.agentVersion, old: isOlderVersion(r.agentVersion, minimum) })) };
}
export async function setMinimumAgentVersion(pc: PlatformCtx, version: string) {
  await assertPlatform(pc);
  const v = version.trim();
  if (v && !/^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)) throw new ValidationError("Use números separados por ponto, como 1.4.2.");
  await saveSetting("agent:min", v || null);
  await audit({ action: "platform.agent_min_version", userId: pc.userId, resourceType: "setting", metadata: { to: v || null }, meta: pc.meta });
}

export type PriceInput = { tooCheap: number; cheap: number; expensive: number; tooExpensive: number; teamSize: string };
/** Resposta pública e anônima: valores em reais por mês, em ordem crescente. */
export async function savePriceAnswer(i: PriceInput) {
  const v = [i.tooCheap, i.cheap, i.expensive, i.tooExpensive];
  if (v.some((n) => !Number.isInteger(n) || n < 1 || n > 100_000)) throw new ValidationError("Informe valores inteiros em reais.");
  if (v.some((n, k) => k > 0 && n < v[k - 1]!)) throw new ValidationError("Os quatro valores precisam ir do menor para o maior.");
  if (!(TEAM_SIZES as readonly string[]).includes(i.teamSize)) throw new ValidationError("Escolha o tamanho da equipe.");
  await db.priceAnswer.create({ data: i });
}
export async function priceSurvey(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.priceAnswer.findMany({ orderBy: { createdAt: "desc" }, take: 2000 });
  return ["Todos", ...TEAM_SIZES].map((size) => {
    const mine = size === "Todos" ? rows : rows.filter((r) => r.teamSize === size);
    return { size, answers: mine.length, tooCheap: median(mine.map((r) => r.tooCheap)), cheap: median(mine.map((r) => r.cheap)), expensive: median(mine.map((r) => r.expensive)), tooExpensive: median(mine.map((r) => r.tooExpensive)) };
  }).filter((r) => r.answers > 0);
}
