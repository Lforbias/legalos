import { db } from "@/lib/db/client";
import { dateToYmd, todayYmd } from "@/lib/dates/ymd";
import { findMilestone, MILESTONE_LABEL, type Milestone, type Signal } from "@/lib/finance/money-hunt";
import { fromCents, toCents } from "@/lib/finance/money";
import { percentOfCents } from "@/lib/finance/acerto";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility } from "./case.service";

/**
 * Caça ao dinheiro esquecido: processos com alvará, acordo ou trânsito favorável nos últimos 12 meses e sem cobrança
 * de honorários lançada depois disso. Calculado na hora, a cada visita. "Ignorar" guarda motivo e vale até aparecer um
 * marco mais novo.
 */

const WINDOW_DAYS = 365;
/** Cobrança lançada até 30 dias antes do marco (acordo fechado antes da homologação) também conta. */
const CHARGE_SLACK_DAYS = 30;
const DAY = 86_400_000;
const WORDS = ["alvar", "acordo", "transa", "julgad", "julgo", "procedente", "levantamento", "valores"];
const key = (caseId: string, kind: Milestone) => `caca:${caseId}:${kind}`;

export async function moneyHunt(ctx: TenantContext, now: Date = new Date()) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const like = (field: "title" | "description" | "content") => WORDS.map((w) => ({ [field]: { contains: w, mode: "insensitive" as const } }));
  const visible = { AND: [{ organizationId: org, deletedAt: null }, caseVisibility(ctx)] };
  const [events, notices] = await Promise.all([
    db.caseEvent.findMany({ where: { organizationId: org, occurredAt: { gte: since }, kind: { endsWith: "_MOVEMENT" }, case: visible, OR: [...like("title"), ...like("description")] }, orderBy: { occurredAt: "desc" }, take: 20000, select: { caseId: true, title: true, description: true, occurredAt: true } }),
    db.courtNotice.findMany({ where: { organizationId: org, deletedAt: null, status: { not: "DISCARDED" }, receivedAt: { gte: since }, case: { is: visible }, OR: like("content") }, orderBy: { receivedAt: "desc" }, take: 5000, select: { caseId: true, title: true, content: true, publishedAt: true, receivedAt: true } }),
  ]);
  const signals = new Map<string, Signal[]>();
  const push = (id: string, s: Signal) => signals.set(id, [...(signals.get(id) ?? []), s]);
  for (const e of events) push(e.caseId, { text: `${e.title}. ${e.description ?? ""}`, at: e.occurredAt });
  for (const n of notices) push(n.caseId!, { text: `${n.title}. ${n.content}`, at: n.publishedAt ?? n.receivedAt });
  const ids = [...signals.keys()];
  const empty = { rows: [] as Row[], ignored: [] as Row[], total: "0.00", withoutBase: 0 };
  if (!ids.length) return empty;

  const [cases, entries, contracts, settlements, dismissals] = await Promise.all([
    db.case.findMany({ where: { organizationId: org, id: { in: ids } }, select: { id: true, title: true, number: true, claimValue: true, parties: { where: { isOurClient: true }, select: { role: true, clientId: true, name: true }, take: 1 } } }),
    db.financeEntry.findMany({ where: { organizationId: org, caseId: { in: ids }, kind: "RECEIVABLE", type: "FEE", status: { not: "CANCELED" } }, select: { caseId: true, issueDate: true } }),
    db.feeContract.findMany({ where: { organizationId: org, caseId: { in: ids }, status: "ACTIVE" }, select: { caseId: true, percent: true, fixedAmount: true, expectedBase: true } }),
    db.feeSettlement.findMany({ where: { organizationId: org, caseId: { in: ids } }, select: { caseId: true, receivedOn: true, receiveJournalId: true, feeJournalId: true, expenseJournalId: true } }),
    db.feeMoneyResolution.findMany({ where: { organizationId: org, sourceKey: { startsWith: "caca:" } }, select: { sourceKey: true, note: true, resolvedAt: true } }),
  ]);
  const journals = settlements.flatMap((s) => [s.receiveJournalId, s.feeJournalId, s.expenseJournalId]).filter((x): x is string => !!x);
  const reversed = new Set(journals.length ? (await db.journalEntry.findMany({ where: { organizationId: org, reversalOfId: { in: journals } }, select: { reversalOfId: true } })).map((r) => r.reversalOfId) : []);
  const charges = new Map<string, Date>();
  const charged = (caseId: string, at: Date) => { if (!charges.has(caseId) || charges.get(caseId)! < at) charges.set(caseId, at); };
  for (const e of entries) charged(e.caseId!, e.issueDate);
  for (const s of settlements) if (![s.receiveJournalId, s.feeJournalId, s.expenseJournalId].some((j) => j && reversed.has(j))) charged(s.caseId!, s.receivedOn);
  const dismissed = new Map(dismissals.map((d) => [d.sourceKey, d]));
  const today = todayYmd(ctx.timezone);

  const rows: Row[] = [];
  const ignored: Row[] = [];
  for (const c of cases) {
    const party = c.parties[0];
    const side = party?.role === "PLAINTIFF" || party?.role === "DEFENDANT" ? party.role : null;
    const m = findMilestone(signals.get(c.id)!, side);
    if (!m) continue;
    const charge = charges.get(c.id);
    if (charge && charge.getTime() >= m.at.getTime() - CHARGE_SLACK_DAYS * DAY) continue;
    let value: bigint | null = null;
    let source: string | null = null;
    const k = contracts.find((x) => x.caseId === c.id);
    if (k?.fixedAmount) { value = toCents(k.fixedAmount.toString()); source = "valor fixo do contrato"; }
    else if (k?.percent) {
      const base = k.expectedBase ?? c.claimValue;
      if (base) { value = percentOfCents(toCents(base.toString())!, k.percent.toString()); source = k.expectedBase ? "estimativa sobre a base do contrato" : "estimativa sobre o valor da causa"; }
    }
    const day = dateToYmd(m.at);
    const ignore = dismissed.get(key(c.id, m.kind));
    const row: Row = {
      caseId: c.id, caseLabel: c.number ?? c.title, clientId: party?.clientId ?? null, client: party?.name ?? "—",
      kind: m.kind, kindLabel: MILESTONE_LABEL[m.kind], at: day, excerpt: m.excerpt,
      days: Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY)),
      value: value === null ? null : fromCents(value), valueSource: source, hasContract: !!k,
      ignoredNote: ignore && ignore.resolvedAt >= m.at ? ignore.note : null,
    };
    (row.ignoredNote === null ? rows : ignored).push(row);
  }
  rows.sort((a, b) => b.days - a.days);
  return {
    rows,
    ignored,
    total: fromCents(rows.reduce((a, r) => a + (r.value ? toCents(r.value)! : 0n), 0n)),
    withoutBase: rows.filter((r) => r.value === null).length,
  };
}

export type Row = {
  caseId: string; caseLabel: string; clientId: string | null; client: string; kind: Milestone; kindLabel: string; at: string;
  excerpt: string; days: number; value: string | null; valueSource: string | null; hasContract: boolean; ignoredNote: string | null;
};

async function assertHuntCase(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "finance:write");
  const c = await db.case.findFirst({ where: { AND: [{ id: caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true } });
  if (!c) throw new NotFoundError("Processo não encontrado.");
}

export async function ignoreHuntItem(ctx: TenantContext, caseId: string, kind: Milestone, rawNote: string) {
  await assertHuntCase(ctx, caseId);
  const note = rawNote.trim().slice(0, 300);
  if (note.length < 3) throw new ValidationError("Diga por que ignorar.", { reason: ["Informe o motivo."] });
  const data = { note, resolvedById: ctx.userId, resolvedAt: new Date() };
  await db.feeMoneyResolution.upsert({ where: { organizationId_sourceKey: { organizationId: ctx.organizationId, sourceKey: key(caseId, kind) } }, create: { organizationId: ctx.organizationId, sourceKey: key(caseId, kind), ...data }, update: data });
  await audit({ action: "finance.money_hunt_ignore", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { kind, note }, meta: ctx.meta });
}

export async function restoreHuntItem(ctx: TenantContext, caseId: string, kind: Milestone) {
  await assertHuntCase(ctx, caseId);
  await db.feeMoneyResolution.deleteMany({ where: { organizationId: ctx.organizationId, sourceKey: key(caseId, kind) } });
  await audit({ action: "finance.money_hunt_restore", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { kind }, meta: ctx.meta });
}
