/**
 * Admin do SaaS: marcar contas de teste, o "marco que vale" da ativação e as preferências do resumo diário.
 * Mesma regra do painel: só identificação do escritório, datas e contagens.
 */
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export async function setOrganizationTestAccount(pc: PlatformCtx, orgId: string, isTest: boolean) {
  await assertPlatform(pc);
  await db.$transaction(async (tx) => {
    const r = await tx.organization.updateMany({ where: { id: orgId, deletedAt: null, isTestAccount: !isTest }, data: { isTestAccount: isTest } });
    if (r.count !== 1) {
      if (!(await tx.organization.findFirst({ where: { id: orgId, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Escritório não encontrado.");
      throw new ConflictError(isTest ? "O escritório já é uma conta de teste." : "O escritório não é uma conta de teste.");
    }
    await audit({ action: isTest ? "platform.org_test_mark" : "platform.org_test_unmark", organizationId: orgId, userId: pc.userId, resourceType: "organization", resourceId: orgId, meta: pc.meta }, tx);
  });
}

export const MILESTONES = {
  client: "Cadastrou o primeiro cliente",
  case: "Cadastrou o primeiro processo ou caso",
  deadline: "Criou o primeiro prazo",
  task: "Criou a primeira tarefa",
  document: "Guardou o primeiro documento",
  message: "Enviou a primeira mensagem no WhatsApp",
  finance: "Fez o primeiro lançamento financeiro",
  team: "Passou a ter a segunda pessoa na equipe",
} as const;
export type MilestoneKey = keyof typeof MILESTONES;
const isMilestone = (k: string): k is MilestoneKey => Object.prototype.hasOwnProperty.call(MILESTONES, k);

export async function metricsSettings(pc: PlatformCtx) {
  await assertPlatform(pc);
  const s = await db.platformMetricsSettings.findUnique({ where: { id: "default" } });
  return {
    milestone: s?.activationMilestone && isMilestone(s.activationMilestone) ? s.activationMilestone : null,
    digestEnabled: s?.dailyDigestEnabled ?? false,
    digestSentOn: s?.dailyDigestSentOn ?? null,
  };
}

export async function setActivationMilestone(pc: PlatformCtx, key: string) {
  await assertPlatform(pc);
  if (!isMilestone(key)) throw new ValidationError("Escolha um marco da lista.", { milestone: ["Escolha um marco da lista."] });
  await db.$transaction(async (tx) => {
    await tx.platformMetricsSettings.upsert({ where: { id: "default" }, create: { activationMilestone: key }, update: { activationMilestone: key } });
    await audit({ action: "platform.activation_milestone_update", userId: pc.userId, resourceType: "platform_settings", metadata: { milestone: key }, meta: pc.meta }, tx);
  });
}

export async function setDailyDigestEnabled(pc: PlatformCtx, enabled: boolean) {
  await assertPlatform(pc);
  await db.$transaction(async (tx) => {
    await tx.platformMetricsSettings.upsert({ where: { id: "default" }, create: { dailyDigestEnabled: enabled }, update: { dailyDigestEnabled: enabled } });
    await audit({ action: enabled ? "platform.daily_digest_on" : "platform.daily_digest_off", userId: pc.userId, resourceType: "platform_settings", meta: pc.meta }, tx);
  });
}

/** Data em que cada escritório fez a ação pela primeira vez (vale mesmo que o registro tenha sido apagado depois). */
async function firstDates(key: MilestoneKey, ids: string[]): Promise<Map<string, Date>> {
  const where = { organizationId: { in: ids } };
  if (key === "team") {
    const rows = await db.membership.findMany({ where, orderBy: { createdAt: "asc" }, select: { organizationId: true, createdAt: true } });
    const seen = new Set<string>();
    const out = new Map<string, Date>();
    for (const r of rows) {
      if (!seen.has(r.organizationId)) seen.add(r.organizationId);
      else if (!out.has(r.organizationId)) out.set(r.organizationId, r.createdAt);
    }
    return out;
  }
  const by = ["organizationId"] as ["organizationId"];
  const _min = { createdAt: true } as const;
  const rows = await {
    client: () => db.client.groupBy({ by, where, _min }),
    case: () => db.case.groupBy({ by, where, _min }),
    deadline: () => db.deadline.groupBy({ by, where, _min }),
    task: () => db.task.groupBy({ by, where, _min }),
    document: () => db.document.groupBy({ by, where, _min }),
    message: () => db.whatsappMessage.groupBy({ by, where: { ...where, direction: "OUT" }, _min }),
    finance: () => db.financeEntry.groupBy({ by, where, _min }),
  }[key]();
  return new Map(rows.flatMap((r) => (r._min.createdAt ? [[r.organizationId, r._min.createdAt] as const] : [])));
}

export type MilestoneRow = { id: string; name: string; createdAt: Date; reachedAt: Date | null; days: number | null };

export async function milestoneReport(pc: PlatformCtx) {
  const { milestone } = await metricsSettings(pc);
  if (!milestone) return null;
  const orgs = await db.organization.findMany({ where: { deletedAt: null, isTestAccount: false }, orderBy: { createdAt: "desc" }, select: { id: true, name: true, createdAt: true } });
  const dates = await firstDates(milestone, orgs.map((o) => o.id));
  const rows: MilestoneRow[] = orgs.map((o) => {
    const reachedAt = dates.get(o.id) ?? null;
    return { ...o, reachedAt, days: reachedAt ? Math.max(0, Math.floor((reachedAt.getTime() - o.createdAt.getTime()) / 86_400_000)) : null };
  });
  const reached = rows.filter((r) => r.reachedAt).sort((a, b) => b.reachedAt!.getTime() - a.reachedAt!.getTime());
  return { milestone, total: rows.length, reached, pending: rows.filter((r) => !r.reachedAt), pct: rows.length ? Math.round((reached.length / rows.length) * 100) : 0 };
}
