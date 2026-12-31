/** Admin do SaaS: antes e depois, rotinas fora do normal, caminho do cliente, ondas e exames do agente, perguntas, confiança na comunidade, preço agendado e pausa de cobrança. */
import { AGENT_CHECKS, matchQuestion, RINGS, type AgentCheck, type Answer, type Ring } from "@/lib/admin/wave11";
import { isOlderVersion } from "@/lib/admin/wave9";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { JOBS, type JobKey } from "@/server/job-runs";
import { audit } from "./audit.service";
import { assertPlatform, updatePlan, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;
const setting = async (key: string) => (await db.adminSetting.findUnique({ where: { key } }))?.value ?? null;
async function saveSetting(key: string, value: string | null) {
  if (value === null) await db.adminSetting.deleteMany({ where: { key } });
  else await db.adminSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const todaySp = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);

export async function saveProposalPreview(pc: PlatformCtx, id: string, i: { previewUrl: string; beforeNote: string; afterNote: string }) {
  await assertPlatform(pc);
  const url = i.previewUrl.trim();
  if (url && !/^https:\/\/[^\s]+$|^http:\/\/localhost(:\d+)?(\/[^\s]*)?$/.test(url)) throw new ValidationError("O endereço de teste precisa começar com https:// (ou http://localhost).");
  const found = await db.changeProposal.updateMany({ where: { id }, data: { previewUrl: url || null, beforeNote: i.beforeNote.trim().slice(0, 1000) || null, afterNote: i.afterNote.trim().slice(0, 1000) || null } });
  if (!found.count) throw new NotFoundError("Proposta não encontrada.");
}

/** Últimas 24 h de cada rotina contra os 14 dias anteriores: falhas demais ou demora de 3 vezes o costume. */
export async function oddRoutines(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const rows = await db.jobRun.findMany({ where: { startedAt: { gte: new Date(now.getTime() - 15 * DAY) } }, select: { job: true, status: true, startedAt: true, durationMs: true }, take: 20_000, orderBy: { startedAt: "desc" } });
  const cut = now.getTime() - DAY;
  const stats = (list: typeof rows) => {
    const times = list.map((r) => r.durationMs).filter((d): d is number => d !== null);
    return { runs: list.length, failRate: list.length ? list.filter((r) => r.status === "ERROR").length / list.length : 0, avg: times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0 };
  };
  return (Object.keys(JOBS) as JobKey[]).flatMap((job) => {
    const mine = rows.filter((r) => r.job === job);
    const today = stats(mine.filter((r) => r.startedAt.getTime() >= cut));
    const before = stats(mine.filter((r) => r.startedAt.getTime() < cut));
    if (today.runs < 3 || before.runs < 10) return [];
    const why: string[] = [];
    if (today.failRate - before.failRate >= 0.2) why.push(`falhou em ${Math.round(today.failRate * 100)}% das vezes, contra ${Math.round(before.failRate * 100)}% de costume`);
    if (before.avg > 1000 && today.avg > before.avg * 3) why.push(`demorou ${Math.round(today.avg / 1000)} s em média, contra ${Math.round(before.avg / 1000)} s`);
    return why.length ? [{ job, label: JOBS[job].label, why: why.join("; ") }] : [];
  });
}

const PATHS = ["/api/health", "/api/ready", "/login", "/register", "/inicio"] as const;
export type PathCheck = { at: string; results: { path: string; ok: boolean; status: number; ms: number }[] };
/** Percorre as portas de entrada como um visitante. Não entra em conta nenhuma. */
export async function runCustomerPath(base = process.env.APP_URL, fetcher: typeof fetch = fetch): Promise<PathCheck | null> {
  if (!base) return null;
  const results: PathCheck["results"] = [];
  for (const path of PATHS) {
    const start = Date.now();
    let status = 0;
    try {
      status = (await fetcher(new URL(path, base), { redirect: "manual", signal: AbortSignal.timeout(8000), cache: "no-store" })).status;
    } catch {
      status = 0;
    }
    results.push({ path, status, ok: status >= 200 && status < 400, ms: Date.now() - start });
  }
  const check = { at: new Date().toISOString(), results };
  await saveSetting("path:last", JSON.stringify(check));
  return check;
}
export async function lastCustomerPath(): Promise<PathCheck | null> {
  const v = await setting("path:last");
  return v ? (JSON.parse(v) as PathCheck) : null;
}

export async function agentFleet(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.boxLabRuntime.findMany({ take: 100, orderBy: { lastHeartbeatAt: "desc" }, select: { id: true, label: true, ring: true, checks: true, agentVersion: true, organization: { select: { name: true } } } });
  const base = await setting("agent:min");
  const perRing = Object.fromEntries(await Promise.all((Object.keys(RINGS) as Ring[]).map(async (r) => [r, await setting(`agent:min:${r}`)] as const))) as Record<Ring, string | null>;
  return {
    perRing,
    rows: rows.map((r) => {
      const ring = (Object.hasOwn(RINGS, r.ring) ? r.ring : "todos") as Ring;
      const checks = Array.isArray(r.checks) ? (r.checks as AgentCheck[]).filter((c) => Object.hasOwn(AGENT_CHECKS, c.id)) : [];
      return { id: r.id, label: r.label, office: r.organization.name, ring, version: r.agentVersion, old: isOlderVersion(r.agentVersion, perRing[ring] ?? base), checked: checks.length, failed: checks.filter((c) => !c.ok).map((c) => AGENT_CHECKS[c.id]) };
    }),
  };
}
export async function setRing(pc: PlatformCtx, runtimeId: string, ring: string) {
  await assertPlatform(pc);
  if (!Object.hasOwn(RINGS, ring)) throw new ValidationError("Onda inválida.");
  const r = await db.boxLabRuntime.updateMany({ where: { id: runtimeId }, data: { ring } });
  if (!r.count) throw new NotFoundError("Instalação não encontrada.");
}
export async function setRingVersion(pc: PlatformCtx, ring: string, version: string) {
  await assertPlatform(pc);
  const v = version.trim();
  if (!Object.hasOwn(RINGS, ring)) throw new ValidationError("Onda inválida.");
  if (v && !/^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)) throw new ValidationError("Use números separados por ponto, como 1.4.2.");
  await saveSetting(`agent:min:${ring}`, v || null);
  await audit({ action: "platform.agent_ring_version", userId: pc.userId, resourceType: "setting", metadata: { ring, to: v || null }, meta: pc.meta });
}

/** Perguntas prontas, respondidas só com contagens. Nada é enviado para fora. */
export async function answerQuestion(pc: PlatformCtx, q: string, now = new Date()): Promise<Answer | null> {
  await assertPlatform(pc);
  const found = matchQuestion(q);
  if (!found) return null;
  const real = { deletedAt: null, isTestAccount: false };
  const offices = (status: "ACTIVE" | "TRIALING" | "PAST_DUE") => db.organization.count({ where: { ...real, subscription: { status } } });
  const n = (v: number, what: string, href: string): Answer => ({ text: `${v} ${what}`, href });
  switch (found.key) {
    case "novos": return n(await db.organization.count({ where: { ...real, createdAt: { gte: new Date(now.getTime() - 30 * DAY) } } }), "escritórios entraram nos últimos 30 dias.", "/admin/escritorios");
    case "pagando": return n(await offices("ACTIVE"), "escritórios com assinatura ativa.", "/admin/escritorios");
    case "teste": return n(await offices("TRIALING"), "escritórios em teste.", "/admin/escritorios");
    case "atraso": return n(await offices("PAST_DUE"), "escritórios com pagamento atrasado.", "/admin/escritorios");
    case "parados": {
      const orgs = await db.organization.findMany({ where: real, select: { id: true } });
      const used = await db.auditLog.groupBy({ by: ["organizationId"], where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) }, userId: { not: null }, organizationId: { in: orgs.map((o) => o.id) } } });
      return n(orgs.length - used.length, "escritórios sem uso nos últimos 7 dias.", "/admin/escritorios");
    }
    case "reportes": return n(await db.feedbackReport.count({ where: { status: { not: "RESOLVED" } } }), "reportes em aberto.", "/admin/reportes");
    case "usuarios": return n(await db.user.count({ where: { disabledAt: null } }), "usuários ativos.", "/admin/usuarios");
  }
}

export const TRUST_AFTER = 3;
export const trustEnabled = async () => (await setting("community:trust")) === "on";
export async function setTrust(pc: PlatformCtx, on: boolean) {
  await assertPlatform(pc);
  await saveSetting("community:trust", on ? "on" : null);
  await audit({ action: "platform.community_trust", userId: pc.userId, resourceType: "setting", metadata: { to: on }, meta: pc.meta });
}
/** Quem já teve 3 publicações aprovadas, nenhuma removida e nenhuma denúncia publica direto. Desligado por padrão. */
export async function isTrustedMember(memberId: string): Promise<boolean> {
  if (!(await trustEnabled())) return false;
  const [r] = await db.$queryRaw<{ ok: number; bad: number }[]>`
    WITH mine AS (
      SELECT id, status FROM audience_questions WHERE member_id = ${memberId}::uuid
      UNION ALL SELECT id, status FROM audience_replies WHERE member_id = ${memberId}::uuid)
    SELECT count(*) FILTER (WHERE status = 'approved')::int AS ok,
           (count(*) FILTER (WHERE status = 'hidden') + (SELECT count(*) FROM audience_reports r WHERE r.target_id IN (SELECT id FROM mine)))::int AS bad
    FROM mine`;
  return Boolean(r && r.ok >= TRUST_AFTER && r.bad === 0);
}

export async function listScheduledPrices(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.scheduledPrice.findMany({ orderBy: { applyOn: "asc" } });
}
/** Vale para os planos internos; os oficiais continuam definidos no código. */
export async function schedulePrice(pc: PlatformCtx, planKey: string, priceCents: number, applyOn: string, now = new Date()) {
  await assertPlatform(pc);
  if (!Number.isInteger(priceCents) || priceCents < 100 || priceCents > 100_000_000) throw new ValidationError("Preço inválido.");
  if (!isDate(applyOn) || applyOn <= todaySp(now)) throw new ValidationError("Escolha uma data futura.");
  const { LEGALOS_PLANS } = await import("@/config/pricing");
  if (LEGALOS_PLANS.some((p) => p.id === planKey)) throw new ValidationError("Os planos oficiais são definidos no código e não aceitam reajuste por aqui.");
  if (!(await db.plan.findUnique({ where: { key: planKey }, select: { id: true } }))) throw new NotFoundError("Plano não encontrado.");
  const data = { priceCents, applyOn: new Date(applyOn), createdById: pc.userId };
  await db.scheduledPrice.upsert({ where: { planKey }, create: { planKey, ...data }, update: data });
  await audit({ action: "platform.price_scheduled", userId: pc.userId, resourceType: "plan", metadata: { planKey, to: priceCents, applyOn }, meta: pc.meta });
}
export async function cancelScheduledPrice(pc: PlatformCtx, planKey: string) {
  await assertPlatform(pc);
  await db.scheduledPrice.deleteMany({ where: { planKey } });
}
/** Rotina: aplica no dia, em nome de quem agendou (e só se ainda for administrador). */
export async function applyDuePrices(now = new Date()): Promise<number> {
  const due = await db.scheduledPrice.findMany({ where: { applyOn: { lte: new Date(todaySp(now)) } } });
  let done = 0;
  for (const d of due) {
    const plan = await db.plan.findUnique({ where: { key: d.planKey } });
    if (plan) {
      await updatePlan({ userId: d.createdById, meta: {} }, d.planKey, { priceCents: d.priceCents, maxUsers: plan.maxUsers, maxProcesses: plan.maxProcesses, maxWhatsappNumbers: plan.maxWhatsappNumbers, maxStorageMb: plan.maxStorageMb, maxAiTokensMonth: plan.maxAiTokensMonth });
      done++;
    }
    await db.scheduledPrice.delete({ where: { planKey: d.planKey } });
  }
  return done;
}

/** Só registra a pausa e a data de volta. Não mexe em cobrança no provedor de pagamento. */
export async function setBillingPause(pc: PlatformCtx, organizationId: string, until: string | null, reason: string, now = new Date()) {
  await assertPlatform(pc);
  if (until !== null && (!isDate(until) || until <= todaySp(now))) throw new ValidationError("Escolha uma data futura para voltar a cobrar.");
  if (until !== null && reason.trim().length < 3) throw new ValidationError("Escreva o motivo da pausa.");
  const r = await db.subscription.updateMany({ where: { organizationId }, data: { billingPausedUntil: until ? new Date(until) : null, pauseReason: until ? reason.trim().slice(0, 200) : null } });
  if (!r.count) throw new NotFoundError("Este escritório não tem assinatura.");
  await audit({ action: "platform.billing_pause", organizationId, userId: pc.userId, resourceType: "subscription", resourceId: organizationId, metadata: { to: until, reason: until ? reason.trim().slice(0, 200) : null }, meta: pc.meta });
}
export async function billingPauses(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const [paused, offices] = await Promise.all([
    db.subscription.findMany({ where: { billingPausedUntil: { gte: new Date(todaySp(now)) } }, select: { organizationId: true, billingPausedUntil: true, pauseReason: true, organization: { select: { name: true } } } }),
    db.organization.findMany({ where: { deletedAt: null, subscription: { isNot: null } }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
  ]);
  return { paused: paused.map((p) => ({ organizationId: p.organizationId, office: p.organization.name, until: p.billingPausedUntil!, reason: p.pauseReason ?? "" })), offices };
}
