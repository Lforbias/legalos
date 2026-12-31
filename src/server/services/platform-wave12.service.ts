/** Admin do SaaS: papéis, exemplos, passeio, e-mails de começo, diagnóstico, arquivo da auditoria, newsletter e erros por escritório. */
import { gzipSync } from "node:zlib";
import { ADMIN_ROLES, NUDGES, roleAllows, TOUR_STEPS, type AdminRole, type Area } from "@/lib/admin/wave12";
import { db } from "@/lib/db/client";
import { getMailer, sendMailSafe } from "@/lib/mail/mailer";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;
const setting = async (key: string) => (await db.adminSetting.findUnique({ where: { key } }))?.value ?? null;
async function saveSetting(key: string, value: string | null) {
  if (value === null) await db.adminSetting.deleteMany({ where: { key } });
  else await db.adminSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export const adminRole = async (userId: string): Promise<string> => (await db.platformAdmin.findUnique({ where: { userId }, select: { role: true } }))?.role ?? "dono";
export async function assertRole(pc: PlatformCtx, area: Area) {
  if (!roleAllows(await adminRole(pc.userId), area)) throw new ForbiddenError();
}
export async function listTeam(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.platformAdmin.findMany({ select: { userId: true, role: true, user: { select: { name: true, email: true } } }, orderBy: { grantedAt: "asc" } });
  return { me: await adminRole(pc.userId), rows: rows.map((r) => ({ userId: r.userId, role: r.role, name: r.user.name, email: r.user.email })) };
}
export async function setRole(pc: PlatformCtx, userId: string, role: string) {
  await assertPlatform(pc);
  if (!Object.hasOwn(ADMIN_ROLES, role)) throw new ValidationError("Papel inválido.");
  if ((await adminRole(pc.userId)) !== "dono") throw new ForbiddenError();
  await db.$transaction(async (tx) => {
    const current = await tx.platformAdmin.findUnique({ where: { userId }, select: { role: true } });
    if (!current) throw new NotFoundError("Essa pessoa não administra a plataforma.");
    if (current.role === "dono" && role !== "dono" && (await tx.platformAdmin.count({ where: { role: "dono", user: { disabledAt: null } } })) <= 1) throw new ConflictError("Precisa sobrar ao menos um Dono.");
    await tx.platformAdmin.update({ where: { userId }, data: { role: role as AdminRole } });
    await audit({ action: "platform.admin_role", userId: pc.userId, resourceType: "user", resourceId: userId, metadata: { from: current.role, to: role }, meta: pc.meta }, tx);
  });
}

type Sample = { client: string; case: string };
const sampleKey = (organizationId: string) => `sample:${organizationId}`;
export const hasSample = async (organizationId: string) => (await setting(sampleKey(organizationId))) !== null;
/** Um cliente e um processo claramente de mentira. Nada é enviado a ninguém. */
export async function createSample(organizationId: string) {
  if (await hasSample(organizationId)) throw new ConflictError("O exemplo já existe.");
  const client = await db.client.create({ data: { organizationId, type: "PERSON", name: "Exemplo · Maria de Teste (fictícia)" }, select: { id: true } });
  const c = await db.case.create({ data: { organizationId, title: "Exemplo · Ação fictícia para experimentar" }, select: { id: true } });
  await saveSetting(sampleKey(organizationId), JSON.stringify({ client: client.id, case: c.id }));
}
/** Vai para a lixeira (exclusão lógica): só o que o próprio exemplo criou. */
export async function removeSample(organizationId: string) {
  const raw = await setting(sampleKey(organizationId));
  if (!raw) return;
  const s = JSON.parse(raw) as Sample;
  await db.case.updateMany({ where: { id: s.case, organizationId }, data: { deletedAt: new Date() } });
  await db.client.updateMany({ where: { id: s.client, organizationId }, data: { deletedAt: new Date() } });
  await saveSetting(sampleKey(organizationId), null);
}
export async function sampleCount(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.adminSetting.count({ where: { key: { startsWith: "sample:" } } });
}
/** Só em conta marcada como teste: nunca mistura exemplo com dado de escritório de verdade. */
export async function fillDemoOffice(pc: PlatformCtx, organizationId: string) {
  await assertPlatform(pc);
  const org = await db.organization.findFirst({ where: { id: organizationId, deletedAt: null }, select: { isTestAccount: true } });
  if (!org) throw new NotFoundError("Escritório não encontrado.");
  if (!org.isTestAccount) throw new ValidationError("Marque o escritório como conta de teste antes de preencher a demonstração.");
  await removeSample(organizationId);
  await createSample(organizationId);
  await audit({ action: "platform.demo_filled", organizationId, userId: pc.userId, resourceType: "organization", resourceId: organizationId, meta: pc.meta });
}
export const demoCandidates = () => db.organization.findMany({ where: { isTestAccount: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 100 });

export const tourEnabled = async () => (await setting("tour")) === "on";
export async function setTour(pc: PlatformCtx, on: boolean) {
  await assertPlatform(pc);
  await saveSetting("tour", on ? "on" : null);
}
export async function seenTourStep(userId: string, step: number) {
  if (!Number.isInteger(step) || step < 0 || step >= TOUR_STEPS.length) return;
  await db.tourView.createMany({ data: { userId, step }, skipDuplicates: true });
}
export const tourFinished = async (userId: string) => (await db.tourView.count({ where: { userId, step: TOUR_STEPS.length - 1 } })) > 0;
export async function tourFunnel(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.tourView.groupBy({ by: ["step"], _count: { _all: true } });
  return TOUR_STEPS.map((s, i) => ({ title: s.title, seen: rows.find((r) => r.step === i)?._count._all ?? 0 }));
}

export const nudgesSince = async () => setting("nudges");
/** Liga a partir de agora: escritório que já existia nunca recebe. */
export async function setNudges(pc: PlatformCtx, on: boolean, now = new Date()) {
  await assertPlatform(pc);
  await saveSetting("nudges", on ? now.toISOString() : null);
  await audit({ action: "platform.nudges", userId: pc.userId, resourceType: "setting", metadata: { to: on }, meta: pc.meta });
}
/** Rotina: no máximo um e-mail por escritório por vez, só enquanto o passo não foi feito. */
export async function runNudges(now = new Date(), send = sendMailSafe): Promise<number> {
  const since = await setting("nudges");
  if (!since || (send === sendMailSafe && !getMailer().delivers)) return 0;
  const orgs = await db.organization.findMany({
    // só o primeiro mês: depois disso não há mais aviso, e a fila não cresce para sempre
    where: { createdAt: { gte: new Date(Math.max(Date.parse(since), now.getTime() - 30 * DAY)) }, deletedAt: null, suspendedAt: null, isTestAccount: false },
    orderBy: { createdAt: "desc" },
    take: 2000,
    select: { id: true, createdAt: true, onboardingSends: { select: { step: true, sentAt: true } }, memberships: { where: { status: "ACTIVE" }, select: { role: { select: { key: true } }, user: { select: { email: true } } } } },
  });
  let sent = 0;
  for (const o of orgs) {
    if (o.onboardingSends.some((s) => now.getTime() - s.sentAt.getTime() < DAY)) continue;
    const owner = o.memberships.find((m) => m.role.key === "OWNER")?.user.email;
    if (!owner) continue;
    const done = {
      client: (await db.client.count({ where: { organizationId: o.id, deletedAt: null }, take: 1 })) > 0,
      case: (await db.case.count({ where: { organizationId: o.id, deletedAt: null }, take: 1 })) > 0,
      team: o.memberships.filter((m) => m.role.key !== "CLIENT").length > 1,
    };
    const next = NUDGES.find((n) => now.getTime() - o.createdAt.getTime() >= n.afterDays * DAY && !done[n.need] && !o.onboardingSends.some((s) => s.step === n.step));
    if (!next) continue;
    // marca antes de enviar: se cair no meio, não repete
    const claimed = await db.onboardingSend.createMany({ data: { organizationId: o.id, step: next.step, sentAt: now }, skipDuplicates: true });
    if (!claimed.count) continue;
    const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
    await send({ to: owner, subject: next.subject, text: `${next.text}\n\n${base}${next.path}\n\nE-mail automático dos primeiros dias. Ele para quando o passo é concluído.` });
    sent++;
  }
  return sent;
}

export async function requestDiagnostic(pc: PlatformCtx, runtimeId: string) {
  await assertPlatform(pc);
  const r = await db.boxLabRuntime.updateMany({ where: { id: runtimeId }, data: { diagnoseRequested: true } });
  if (!r.count) throw new NotFoundError("Instalação não encontrada.");
}
export async function diagnostics(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.boxLabRuntime.findMany({ take: 100, orderBy: { lastHeartbeatAt: "desc" }, select: { id: true, label: true, diagnoseRequested: true, diagnostic: true, organization: { select: { name: true } } } });
  return rows.map((r) => ({ id: r.id, label: r.label, office: r.organization.name, waiting: r.diagnoseRequested, data: (r.diagnostic ?? null) as Record<string, unknown> | null }));
}

/** Um mês inteiro, compactado. Nada é apagado do sistema. */
export async function auditArchive(pc: PlatformCtx, month: string): Promise<Buffer> {
  await assertPlatform(pc);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError("Escolha o mês.");
  const from = new Date(`${month}-01T00:00:00-03:00`);
  const [y, m] = month.split("-").map(Number) as [number, number];
  const to = new Date(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01T00:00:00-03:00`);
  const lines: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.auditLog.findMany({ where: { createdAt: { gte: from, lt: to } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true, createdAt: true, action: true, result: true, organizationId: true, userId: true, ipAddress: true } });
    for (const r of rows) lines.push(JSON.stringify(r));
    if (rows.length < 2000) break;
    cursor = rows[rows.length - 1]!.id;
  }
  await audit({ action: "platform.audit_archive", userId: pc.userId, resourceType: "audit_log", metadata: { month, count: lines.length }, meta: pc.meta });
  return gzipSync(lines.join("\n") + "\n");
}

export async function newsletterStats(pc: PlatformCtx) {
  await assertPlatform(pc);
  const steps = await db.$queryRaw<{ step: string; sent: number; failed: number }[]>`
    SELECT step, count(*) FILTER (WHERE status='sent')::int AS sent, count(*) FILTER (WHERE status='failed')::int AS failed
    FROM audience_mail_deliveries GROUP BY step ORDER BY max(sent_at) DESC LIMIT 12`;
  const [people] = await db.$queryRaw<{ active: number; out: number }[]>`
    SELECT count(*) FILTER (WHERE marketing AND NOT blocked)::int AS active, count(*) FILTER (WHERE NOT marketing)::int AS out FROM audience_members`;
  return { steps, active: people?.active ?? 0, out: people?.out ?? 0 };
}

/** Cruza o código de referência do erro com a trilha: quantos escritórios esbarraram nele. */
export async function affectedByError(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  return db.$queryRaw<{ source: string; message: string; times: number; offices: number }[]>`
    SELECT e.source, e.message, count(DISTINCT e.id)::int AS times,
           count(DISTINCT coalesce(a.organization_id, f.organization_id))::int AS offices
    FROM app_errors e
    LEFT JOIN audit_logs a ON a.correlation_id = e.correlation_id
    LEFT JOIN feedback_reports f ON f.error_ref = e.correlation_id
    WHERE e.created_at >= ${new Date(now.getTime() - 30 * DAY)}
    GROUP BY e.source, e.message
    ORDER BY offices DESC, times DESC LIMIT 15`;
}
