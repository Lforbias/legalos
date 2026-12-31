/** Admin e Comercial: testes no funil, previsão, objeções, preços e conteúdo. */
import { dealForecast } from "@/lib/admin/insights";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { sql } from "@/server/audience/store";
import { audit } from "./audit.service";
import { getSettings, type ComCtx } from "./comercial.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const managerOnly = (cx: ComCtx) => {
  if (cx.role !== "GERENTE") throw new ForbiddenError("Só o gerente comercial pode fazer isso.");
};

const orgTag = (id: string) => `org:${id}`;

async function trialsOutOfFunnel() {
  const subs = await db.subscription.findMany({ where: { status: "TRIALING", trialEndsAt: { gt: new Date() }, organization: { deletedAt: null, suspendedAt: null, isTestAccount: false } }, select: { trialEndsAt: true, organization: { select: { id: true, name: true } } }, orderBy: { trialEndsAt: "asc" }, take: 5000 });
  const have = await db.comProspect.findMany({ where: { tags: { hasSome: subs.map((s) => orgTag(s.organization.id)) } }, select: { tags: true } });
  const done = new Set(have.flatMap((h) => h.tags));
  return subs.filter((s) => !done.has(orgTag(s.organization.id)));
}

export async function countTrialsOutOfFunnel(cx: ComCtx) {
  return cx.role === "GERENTE" ? (await trialsOutOfFunnel()).length : 0;
}

/** Cria no funil quem está testando, com retorno marcado dois dias antes de o teste acabar. */
export async function bringTrialsToFunnel(cx: ComCtx) {
  managerOnly(cx);
  const missing = await trialsOutOfFunnel();
  for (const s of missing) {
    const next = new Date(Math.max(Date.now(), s.trialEndsAt!.getTime() - 2 * 86_400_000));
    await db.comProspect.create({ data: { name: s.organization.name, stage: "CONTATO", tags: ["teste grátis", orgTag(s.organization.id)], nextActionAt: next, nextActionNote: "Falar antes de o teste acabar", ownerId: cx.userId } });
  }
  await audit({ action: "comercial.trials_import", userId: cx.userId, resourceType: "com_prospect", metadata: { created: missing.length }, meta: cx.meta });
  return missing.length;
}

export async function forecastByDeals() {
  const [settings, rows] = await Promise.all([
    getSettings(),
    db.comProspect.findMany({ where: { deletedAt: null, stage: { notIn: ["GANHO", "PERDIDO"] } }, select: { stage: true, expectedCloseAt: true, expectedMonthlyCents: true, probabilityPct: true } }),
  ]);
  return dealForecast(rows.map((r) => ({ expectedCloseAt: r.expectedCloseAt, expectedMonthlyCents: r.expectedMonthlyCents, probability: r.probabilityPct ?? settings.probabilities[r.stage] })));
}

export const listObjections = () => db.comObjection.findMany({ orderBy: { createdAt: "asc" }, take: 50 });

export async function addObjection(cx: ComCtx, objection: string, answer: string) {
  managerOnly(cx);
  const o = objection.trim().slice(0, 200);
  const a = answer.trim().slice(0, 2000);
  if (o.length < 3 || a.length < 3) throw new ValidationError("Escreva a objeção e a resposta.");
  await db.comObjection.create({ data: { objection: o, answer: a } });
}

export async function removeObjection(cx: ComCtx, id: string) {
  managerOnly(cx);
  await db.comObjection.deleteMany({ where: { id } });
}

/** Mudanças de preço dos planos internos, tiradas da trilha de auditoria. */
export async function priceHistory(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.auditLog.findMany({ where: { action: "platform.plan_update" }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, createdAt: true, metadata: true, user: { select: { name: true } } } });
  return rows.flatMap((r) => {
    const m = r.metadata as { key?: string; from?: { priceCents?: number | null }; to?: { priceCents?: number | null } } | null;
    const from = m?.from?.priceCents ?? null;
    const to = m?.to?.priceCents ?? null;
    return m?.key && from !== to ? [{ id: r.id, at: r.createdAt, plan: m.key, from, to, by: r.user?.name ?? "—" }] : [];
  });
}

export async function payingByPlan(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.subscription.groupBy({ by: ["planId"], where: { status: { in: ["ACTIVE", "PAST_DUE"] }, organization: { deletedAt: null, isTestAccount: false } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.planId, r._count._all]));
}

export const STALE_POST_DAYS = 180;

/** Posts publicados há muito tempo sem nova revisão. */
export async function agingPosts(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const before = new Date(now.getTime() - STALE_POST_DAYS * 86_400_000);
  return sql<{ id: string; title: string; reviewed: Date }>(
    "SELECT id,title,COALESCE(reviewed_at,published_at) reviewed FROM audience_posts WHERE status='published' AND COALESCE(reviewed_at,published_at)<$1 ORDER BY 3 LIMIT 30",
    before,
  );
}

/** Do que as pessoas mais perguntam: base para escolher a próxima pauta. */
export async function topicsFromQuestions(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  return sql<{ category: string; total: number; unanswered: number }>(
    `SELECT q.category, count(*)::int total, (count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM audience_replies r WHERE r.question_id=q.id AND r.status='approved')))::int unanswered
     FROM audience_questions q WHERE q.status='approved' AND q.created_at>$1 GROUP BY q.category ORDER BY 2 DESC, 1 LIMIT 10`,
    new Date(now.getTime() - 90 * 86_400_000),
  );
}
