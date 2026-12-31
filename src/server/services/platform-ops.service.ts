/** Admin do SaaS: busca geral, respostas do cadastro, saúde do dia, pausa para manutenção, revisão de acesso e votos do blog. */
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { JOBS, type JobKey } from "@/server/job-runs";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export async function searchEverything(pc: PlatformCtx, raw: string) {
  await assertPlatform(pc);
  const q = raw.trim().slice(0, 80);
  if (q.length < 2) return { q, offices: [], users: [] };
  const like = { contains: q, mode: "insensitive" as const };
  const [offices, users] = await Promise.all([
    db.organization.findMany({ where: { deletedAt: null, OR: [{ name: like }, { slug: like }] }, select: { id: true, name: true, slug: true }, take: 20, orderBy: { name: "asc" } }),
    db.user.findMany({ where: { OR: [{ name: like }, { email: like }] }, select: { id: true, name: true, email: true }, take: 20, orderBy: { name: "asc" } }),
  ]);
  return { q, offices, users };
}

const TEAM: Record<string, string> = { SOLO: "Sozinho", "2_5": "2 a 5 pessoas", "6_15": "6 a 15 pessoas", "16_PLUS": "16 ou mais" };

export function tally(values: string[], top = 8): { label: string; count: number }[] {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR")).slice(0, top);
}

/** O que as pessoas responderam no cadastro, só somado. */
export async function signupAnswers(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.welcomeOnboarding.findMany({ select: { data: true }, orderBy: { createdAt: "desc" }, take: 2000 });
  const data = rows.map((r) => (r.data ?? {}) as { areas?: string[]; mainPains?: string[]; teamSize?: string; city?: string; state?: string });
  return {
    total: rows.length,
    pains: tally(data.flatMap((d) => d.mainPains ?? [])),
    areas: tally(data.flatMap((d) => d.areas ?? [])),
    teams: tally(data.map((d) => (d.teamSize ? TEAM[d.teamSize] ?? d.teamSize : ""))),
    cities: tally(data.map((d) => [d.city?.trim(), d.state].filter(Boolean).join("/"))),
  };
}

/** Cada rotina hoje: quantas vezes rodou, quantas falharam e quando foi a última. */
export async function todayRuns(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  const since = new Date(`${day}T00:00:00-03:00`);
  const rows = await db.jobRun.groupBy({ by: ["job", "status"], where: { startedAt: { gte: since } }, _count: { _all: true }, _max: { startedAt: true } });
  return (Object.keys(JOBS) as JobKey[]).map((job) => {
    const mine = rows.filter((r) => r.job === job);
    const last = mine.map((r) => r._max.startedAt!).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    return { job, label: JOBS[job].label, runs: mine.reduce((n, r) => n + r._count._all, 0), failed: mine.filter((r) => r.status === "ERROR").reduce((n, r) => n + r._count._all, 0), last };
  });
}

/** O passo a passo vale para o tipo do alerta (o começo da chave, antes dos dois-pontos). */
export const alertKind = (key: string) => key.split(":")[0]!;

export async function openAlerts(pc: PlatformCtx) {
  await assertPlatform(pc);
  const [alerts, books, settings] = await Promise.all([
    db.opsAlert.findMany({ orderBy: { openedAt: "asc" }, take: 50 }),
    db.opsRunbook.findMany(),
    db.platformMetricsSettings.findUnique({ where: { id: "default" }, select: { maintenanceUntil: true } }),
  ]);
  const steps = new Map(books.map((b) => [b.key, b.steps]));
  const until = settings?.maintenanceUntil ?? null;
  return { pausedUntil: until && until > new Date() ? until : null, alerts: alerts.map((a) => ({ key: a.key, kind: alertKind(a.key), label: a.label, openedAt: a.openedAt, ackedAt: a.ackedAt, steps: steps.get(alertKind(a.key)) ?? "" })) };
}

export async function saveRunbook(pc: PlatformCtx, kind: string, steps: string) {
  await assertPlatform(pc);
  const key = kind.slice(0, 40);
  const text = steps.trim().slice(0, 4000);
  if (!text) await db.opsRunbook.deleteMany({ where: { key } });
  else await db.opsRunbook.upsert({ where: { key }, create: { key, steps: text }, update: { steps: text } });
}

/** `hours` 0 encerra a pausa. Durante a pausa os problemas continuam na tela, só não saem e-mails. */
export async function setMaintenance(pc: PlatformCtx, hours: number) {
  await assertPlatform(pc);
  if (!Number.isInteger(hours) || hours < 0 || hours > 24) throw new ValidationError("Escolha de 1 a 24 horas.");
  const maintenanceUntil = hours ? new Date(Date.now() + hours * 3_600_000) : null;
  await db.platformMetricsSettings.upsert({ where: { id: "default" }, create: { maintenanceUntil }, update: { maintenanceUntil } });
  await audit({ action: "platform.maintenance", userId: pc.userId, resourceType: "platform_settings", metadata: { hours }, meta: pc.meta });
}

export const ACCESS_REVIEW_DAYS = 90;

export async function accessReview(pc: PlatformCtx) {
  await assertPlatform(pc);
  const [admins, s] = await Promise.all([
    db.platformAdmin.findMany({ select: { user: { select: { id: true, name: true, email: true, lastLoginAt: true, disabledAt: true } } } }),
    db.platformMetricsSettings.findUnique({ where: { id: "default" }, select: { accessReviewedAt: true } }),
  ]);
  const at = s?.accessReviewedAt ?? null;
  return { admins: admins.map((a) => a.user), reviewedAt: at, due: !at || Date.now() - at.getTime() > ACCESS_REVIEW_DAYS * 86_400_000 };
}

export async function confirmAccessReview(pc: PlatformCtx) {
  await assertPlatform(pc);
  const accessReviewedAt = new Date();
  await db.platformMetricsSettings.upsert({ where: { id: "default" }, create: { accessReviewedAt }, update: { accessReviewedAt } });
  await audit({ action: "platform.access_review", userId: pc.userId, resourceType: "platform_settings", meta: pc.meta });
}

/** Quanto cada escritório paga por mês (0 para teste ou cancelado). */
export async function monthlyValue(pc: PlatformCtx, orgIds: string[]) {
  await assertPlatform(pc);
  const rows = await db.subscription.findMany({ where: { organizationId: { in: orgIds }, status: { in: ["ACTIVE", "PAST_DUE"] } }, select: { organizationId: true, plan: { select: { priceCents: true } } } });
  return new Map(rows.map((r) => [r.organizationId, r.plan.priceCents ?? 0]));
}

/** Voto anônimo no fim do post: guarda só a contagem. */
export async function votePost(slug: string, useful: boolean) {
  if (!/^[a-z0-9-]{1,160}$/.test(slug)) throw new NotFoundError("Post não encontrado.");
  await db.postVote.upsert({ where: { slug }, create: { slug, yes: useful ? 1 : 0, no: useful ? 0 : 1 }, update: useful ? { yes: { increment: 1 } } : { no: { increment: 1 } } });
}

export async function postVotes(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.postVote.findMany({ take: 100 });
  return rows.sort((a, b) => b.no - a.no || b.yes - a.yes);
}

/** Por que se perde: os motivos anotados no funil, do mais comum para o menos. */
export async function lossReasons() {
  const noShows = await db.comActivity.count({ where: { kind: "DEMONSTRACAO", outcome: "Faltou", prospect: { deletedAt: null } } });
  const [lost, won] = await Promise.all([
    db.comProspect.findMany({ where: { stage: "PERDIDO", deletedAt: null }, select: { lostReason: true } }),
    db.comProspect.count({ where: { stage: "GANHO", deletedAt: null } }),
  ]);
  return { noShows, won, lost: lost.length, reasons: tally(lost.map((l) => l.lostReason?.replace(/\s+/g, " ").trim().toLowerCase() ?? "")) };
}
