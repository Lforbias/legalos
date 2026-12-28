import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { PAIR_WINDOW_DAYS, samePair } from "@/lib/judicial/notice-clock";
import { zonedToUtc } from "@/lib/dates/zoned";
import { dayStatus } from "@/lib/deadlines/calculator";
import { ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { baseWhere, OPEN } from "./central-judicial.service";

/**
 * Nenhuma intimação sem destino. Destino = prazo, tarefa ou compromisso criado a partir dela, ou ciência
 * (marcada como tratada/descartada). Sem destino além do limite de dias úteis, sobe para quem administra.
 * Só lê; nunca cria prazo nem muda a publicação.
 */
export const DEFAULT_ESCALATION_DAYS = 1;
export const MAX_ESCALATION_DAYS = 30;

export const isBusinessDay = (ymd: string) => dayStatus(ymd, { applyRecess: false }).business;

function addBusinessDays(ymd: string, n: number): string {
  let d = ymd;
  for (let left = n, i = 0; left > 0 && i < 400; i++) {
    d = addDays(d, 1);
    if (isBusinessDay(d)) left--;
  }
  return d;
}

/** Limite do escritório em dias úteis (0 = não cobrar). */
export async function escalationDays(organizationId: string): Promise<number> {
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  const v = (org?.settings as Record<string, unknown> | null)?.noticeEscalationDays;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_ESCALATION_DAYS ? v : DEFAULT_ESCALATION_DAYS;
}

export async function setEscalationDays(ctx: TenantContext, days: number): Promise<void> {
  assertCan(ctx, "organization:manage");
  if (!Number.isInteger(days) || days < 0 || days > MAX_ESCALATION_DAYS) throw new ValidationError(`Informe de 0 a ${MAX_ESCALATION_DAYS} dias úteis.`);
  // junta só esta chave: não sobrescreve outras preferências gravadas no mesmo campo
  await db.$executeRaw`UPDATE organizations SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('noticeEscalationDays', ${days}::int) WHERE id = ${ctx.organizationId}::uuid`;
  await audit({ action: "notice.escalation_limit", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, metadata: { days }, meta: ctx.meta });
}

/** Primeiro destino (prazo, tarefa ou compromisso válido) de cada publicação. */
async function destinations(organizationId: string): Promise<Map<string, Date>> {
  const where = { organizationId, sourceNoticeId: { not: null } };
  const select = { sourceNoticeId: true, createdAt: true } as const;
  const rows = (await Promise.all([
    db.deadline.findMany({ where: { ...where, status: { not: "CANCELED" } }, select }),
    db.task.findMany({ where: { ...where, deletedAt: null, status: { not: "CANCELED" } }, select }),
    db.agendaEvent.findMany({ where: { ...where, deletedAt: null, status: { not: "CANCELED" } }, select }),
  ])).flat();
  const map = new Map<string, Date>();
  for (const r of rows) {
    const cur = map.get(r.sourceNoticeId!);
    if (!cur || r.createdAt < cur) map.set(r.sourceNoticeId!, r.createdAt);
  }
  return map;
}

/**
 * O mesmo ato chega pelo Diário e pelo PJe/eproc: se uma via já tem destino (ou ciência), a outra também tem.
 * Pareamento um a um (datas mais próximas), para um prazo não dar por resolvidos dois atos diferentes.
 */
async function shareWithTwins(organizationId: string, open: { id: string; caseId: string | null }[], dest: Map<string, Date>): Promise<void> {
  const caseIds = [...new Set(open.filter((n) => n.caseId && !dest.has(n.id)).map((n) => n.caseId!))];
  if (!caseIds.length) return;
  const rows = await db.courtNotice.findMany({
    where: { organizationId, deletedAt: null, duplicateOfId: null, caseId: { in: caseIds }, sourceSystem: { in: ["djen", "pje", "eproc"] } },
    select: { id: true, caseId: true, sourceSystem: true, publishedAt: true, receivedAt: true, status: true, processedAt: true },
  });
  const day = (r: (typeof rows)[number]) => (r.publishedAt ?? r.receivedAt).toISOString().slice(0, 10);
  const pairs: { d: (typeof rows)[number]; e: (typeof rows)[number]; gap: number }[] = [];
  for (const d of rows.filter((r) => r.sourceSystem === "djen")) {
    for (const e of rows.filter((r) => r.sourceSystem !== "djen" && r.caseId === d.caseId)) {
      const gap = Math.abs(Date.parse(day(d)) - Date.parse(day(e)));
      if (gap <= PAIR_WINDOW_DAYS * 86_400_000 && samePair(day(d), day(e))) pairs.push({ d, e, gap });
    }
  }
  const used = new Set<string>();
  const doneAt = (r: (typeof rows)[number]) => dest.get(r.id) ?? (r.status === "PROCESSED" || r.status === "DISCARDED" ? r.processedAt : null);
  for (const { d, e } of pairs.sort((a, b) => a.gap - b.gap || a.d.id.localeCompare(b.d.id) || a.e.id.localeCompare(b.e.id))) {
    if (used.has(d.id) || used.has(e.id)) continue;
    used.add(d.id);
    used.add(e.id);
    const fromD = doneAt(d);
    const fromE = doneAt(e);
    if (fromD && !fromE) dest.set(e.id, fromD);
    if (fromE && !fromD) dest.set(d.id, fromE);
  }
}

export type StalledNotice = { id: string; title: string; caseNumber: string | null; caseTitle: string | null; arrivedOn: string; responsible: string | null };
export type NoticeFollowup = { received: number; treated: number; pending: number; limitDays: number; stalledTotal: number; stalled: StalledNotice[] };

/** Fechamento do dia ("recebidas, tratadas, faltam") e paradas, no fuso do escritório e respeitando sigilo. */
export async function noticeFollowup(ctx: TenantContext, now = new Date()): Promise<NoticeFollowup> {
  assertCan(ctx, "cases:read");
  const tz = ctx.timezone || "America/Sao_Paulo";
  const today = todayYmd(tz, now);
  const dayStart = zonedToUtc(today, "00:00", tz);
  const dayEnd = zonedToUtc(addDays(today, 1), "00:00", tz);
  const base = baseWhere(ctx);
  const and = (...extra: Prisma.CourtNoticeWhereInput[]): Prisma.CourtNoticeWhereInput => ({ ...base, AND: [...(base.AND as Prisma.CourtNoticeWhereInput[]), { duplicateOfId: null }, ...extra] });
  const [limitDays, dest, received, closed, open] = await Promise.all([
    escalationDays(ctx.organizationId),
    destinations(ctx.organizationId),
    db.courtNotice.count({ where: and({ createdAt: { gte: dayStart, lt: dayEnd } }) }),
    db.courtNotice.findMany({ where: and({ status: { in: ["PROCESSED", "DISCARDED"] }, processedAt: { gte: dayStart, lt: dayEnd } }), select: { id: true } }),
    db.courtNotice.findMany({ where: and(OPEN), orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, createdAt: true, snoozedUntil: true, caseId: true } }),
  ]);
  await shareWithTwins(ctx.organizationId, open, dest);
  const without = open.filter((n) => !dest.has(n.id));
  const destinedToday = open.filter((n) => { const at = dest.get(n.id); return at && at >= dayStart && at < dayEnd; }).length;
  // quem já tinha destino em dia anterior não conta de novo ao ser encerrado hoje
  const closedToday = closed.filter((n) => { const at = dest.get(n.id); return !at || at >= dayStart; }).length;

  const late = limitDays === 0 ? [] : without.filter((n) => {
    if (n.snoozedUntil && n.snoozedUntil.toISOString().slice(0, 10) > today) return false;
    return today > addBusinessDays(todayYmd(tz, n.createdAt), limitDays);
  });
  const ids = late.slice(0, 10).map((n) => n.id);
  const rows = ids.length
    ? await db.courtNotice.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, title: true, caseNumber: true, createdAt: true, assigneeId: true, case: { select: { title: true, number: true, members: { where: { role: "RESPONSIBLE", user: { disabledAt: null, memberships: { some: { organizationId: ctx.organizationId, status: "ACTIVE" } } } }, select: { user: { select: { name: true } } } } } } } })
    : [];
  const assignees = rows.map((r) => r.assigneeId).filter((x): x is string => !!x);
  const users = assignees.length ? await db.user.findMany({ where: { id: { in: assignees }, disabledAt: null, memberships: { some: { organizationId: ctx.organizationId, status: "ACTIVE" } } }, select: { id: true, name: true } }) : [];
  const stalled = rows.map((r) => ({
    id: r.id,
    title: r.title,
    caseNumber: r.case?.number ?? r.caseNumber,
    caseTitle: r.case?.title ?? null,
    arrivedOn: todayYmd(tz, r.createdAt),
    responsible: users.find((u) => u.id === r.assigneeId)?.name ?? (r.case?.members.map((m) => m.user.name).join(", ") || null),
  }));
  return { received, treated: closedToday + destinedToday, pending: without.length, limitDays, stalledTotal: late.length, stalled };
}
