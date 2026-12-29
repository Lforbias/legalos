import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, ymdToDate } from "@/lib/dates/ymd";
import { COMMISSION_BASES, COMMISSION_DUE_RULES, commissionCents, commissionDueDate, parsePercent } from "@/lib/finance/commission";
import { centsOf } from "@/lib/finance/chart";
import { fromCents } from "@/lib/finance/money";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { hiddenCaseIds } from "./case.service";
import { assertPeriodOpen } from "./ledger.service";

const CANCEL_REASON = "Comissão desfeita: recebimento estornado ou pessoa retirada";

/**
 * Acerta as comissões de um honorário com o estado atual das baixas. Pode ser chamada quantas vezes for preciso:
 * cria o que falta, cancela o que perdeu a origem e NUNCA mexe em comissão já paga (no todo ou em parte).
 * Chamar dentro da mesma transação da baixa ou do estorno, depois dela.
 */
export async function syncCommissions(tx: Tx, organizationId: string, entryId: string, actorId: string | null) {
  const source = await tx.financeEntry.findFirst({
    where: { id: entryId, organizationId, kind: "RECEIVABLE", type: "FEE" },
    select: { description: true, amount: true, status: true, caseId: true, clientId: true, commissionShares: true, payments: { where: { reversedAt: null }, select: { id: true, amount: true, paidOn: true } } },
  });
  if (!source) return;
  const existing = await tx.financeEntry.findMany({
    where: { organizationId, commissionSourceId: entryId, status: { not: "CANCELED" } },
    select: { id: true, commissionKey: true, memberUserId: true, paidAmount: true },
  });
  const settings = await tx.commissionSettings.findUnique({ where: { organizationId } });
  if (!settings?.enabled && existing.length === 0) return;

  let shares: { userId: string; percent: unknown }[] = source.commissionShares;
  if (!shares.length && settings?.useCaseResponsible && source.caseId) {
    shares = (await tx.caseMember.findMany({ where: { organizationId, caseId: source.caseId, role: "RESPONSIBLE" }, select: { userId: true } })).map((m) => ({ userId: m.userId, percent: null }));
  }
  const members = await tx.membership.findMany({ where: { organizationId, userId: { in: shares.map((s) => s.userId) } }, select: { userId: true, commissionPercent: true } });

  const desired = new Map<string, { userId: string; cents: bigint; on: string }>();
  for (const share of shares) {
    const member = members.find((m) => m.userId === share.userId);
    if (!member) continue;
    const bps = Math.round(Number(share.percent ?? member.commissionPercent ?? settings?.defaultPercent ?? 0) * 100);
    // o honorário mantém a base com que começou, mesmo que a configuração mude depois
    const mine = existing.filter((e) => e.memberUserId === share.userId);
    const full = mine.length ? mine.some((e) => e.commissionKey?.startsWith("full:")) : settings?.base === "FULL";
    if (full) {
      if (source.status !== "PAID" || !source.payments.length) continue;
      const on = source.payments.map((p) => dateToYmd(p.paidOn)).sort().at(-1)!;
      desired.set(`full:${share.userId}`, { userId: share.userId, cents: commissionCents(centsOf(source.amount), bps), on });
    } else {
      for (const p of source.payments) desired.set(`${p.id}:${share.userId}`, { userId: share.userId, cents: commissionCents(centsOf(p.amount), bps), on: dateToYmd(p.paidOn) });
    }
  }

  for (const e of existing) {
    if (desired.has(e.commissionKey!) || centsOf(e.paidAmount) > 0n) continue;
    await tx.financeEntry.updateMany({ where: { id: e.id, organizationId, paidAmount: 0 }, data: { status: "CANCELED", canceledAt: new Date(), canceledReason: CANCEL_REASON, canceledById: actorId } });
  }
  if (!settings?.enabled) return;
  const have = new Set(existing.map((e) => e.commissionKey));
  for (const [key, c] of desired) {
    if (have.has(key) || c.cents <= 0n) continue;
    await assertPeriodOpen(organizationId, c.on, tx);
    const created = await tx.financeEntry.create({
      data: {
        organizationId, kind: "PAYABLE", type: "EXPENSE", description: `Comissão — ${source.description}`.slice(0, 200), amount: fromCents(c.cents),
        issueDate: ymdToDate(c.on), dueDate: ymdToDate(commissionDueDate(c.on, settings.dueRule, settings.dueDay)),
        caseId: source.caseId, memberUserId: c.userId, commissionSourceId: entryId, commissionKey: key, createdById: actorId,
      },
      select: { id: true },
    });
    await audit({ action: "finance.commission_create", organizationId, userId: actorId ?? undefined, resourceType: "finance_entry", resourceId: created.id, metadata: { sourceEntryId: entryId, amount: fromCents(c.cents) }, meta: undefined }, tx);
  }
}

export type CommissionSettingsInput = {
  enabled: boolean; base: string; dueRule: string; dueDay: number; defaultPercent: string; useCaseResponsible: boolean;
  people: { userId: string; percent: string }[];
};

const percentValue = (raw: string, field: string): string | null => {
  const bps = parsePercent(raw);
  if (bps === undefined) throw new ValidationError("Percentual inválido. Use de 0 a 100, como 10 ou 7,5.", { [field]: ["Percentual inválido."] });
  return bps === null ? null : (bps / 100).toFixed(2);
};

export async function getCommissionSettings(ctx: TenantContext) {
  assertCan(ctx, "finance:read");
  const [s, people] = await Promise.all([
    db.commissionSettings.findUnique({ where: { organizationId: ctx.organizationId } }),
    db.membership.findMany({ where: { organizationId: ctx.organizationId, status: "ACTIVE", role: { key: { not: "CLIENT" } } }, select: { userId: true, commissionPercent: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } }),
  ]);
  const text = (v: { toString(): string } | null | undefined) => (v == null ? "" : String(Number(v.toString())).replace(".", ","));
  return {
    enabled: s?.enabled ?? false, base: s?.base ?? "RECEIPT", dueRule: s?.dueRule ?? "NEXT_MONTH", dueDay: s?.dueDay ?? 5,
    defaultPercent: text(s?.defaultPercent), useCaseResponsible: s?.useCaseResponsible ?? false,
    people: people.map((p) => ({ userId: p.userId, name: p.user.name, percent: text(p.commissionPercent) })),
  };
}

export async function saveCommissionSettings(ctx: TenantContext, input: CommissionSettingsInput) {
  assertCan(ctx, "finance:manage");
  if (!(COMMISSION_BASES as readonly string[]).includes(input.base) || !(COMMISSION_DUE_RULES as readonly string[]).includes(input.dueRule)) throw new ValidationError("Opção inválida.");
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 28) throw new ValidationError("Use um dia de 1 a 28.", { dueDay: ["Use um dia de 1 a 28."] });
  const data = { enabled: !!input.enabled, base: input.base, dueRule: input.dueRule, dueDay: input.dueDay, useCaseResponsible: !!input.useCaseResponsible, defaultPercent: percentValue(input.defaultPercent, "defaultPercent") };
  await db.$transaction(async (tx) => {
    await tx.commissionSettings.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data }, update: data });
    for (const p of input.people) await tx.membership.updateMany({ where: { organizationId: ctx.organizationId, userId: p.userId }, data: { commissionPercent: percentValue(p.percent, "people") } });
    await audit({ action: "finance.commission_settings", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, metadata: { ...data, people: input.people }, meta: ctx.meta }, tx);
  });
}

async function visibleFee(ctx: TenantContext, entryId: string) {
  const hidden = await hiddenCaseIds(ctx);
  const entry = await db.financeEntry.findFirst({ where: { id: entryId, organizationId: ctx.organizationId, kind: "RECEIVABLE", type: "FEE" }, select: { id: true, caseId: true, groupId: true, installmentTotal: true, commissionShares: true } });
  if (!entry || (entry.caseId && hidden.includes(entry.caseId))) throw new NotFoundError("Honorário não encontrado.");
  return entry;
}

export async function getEntryCommission(ctx: TenantContext, entryId: string) {
  assertCan(ctx, "finance:read");
  const entry = await visibleFee(ctx, entryId);
  const [settings, generated] = await Promise.all([
    getCommissionSettings(ctx),
    db.financeEntry.findMany({ where: { organizationId: ctx.organizationId, commissionSourceId: entryId, status: { not: "CANCELED" } }, select: { id: true, amount: true, status: true, dueDate: true, memberUserId: true }, orderBy: { dueDate: "asc" } }),
  ]);
  const name = new Map(settings.people.map((p) => [p.userId, p.name]));
  return {
    enabled: settings.enabled,
    installments: (entry.installmentTotal ?? 1) > 1,
    people: settings.people,
    shares: entry.commissionShares.map((s) => ({ userId: s.userId, percent: s.percent == null ? "" : String(Number(s.percent)).replace(".", ",") })),
    generated: generated.map((g) => ({ id: g.id, name: name.get(g.memberUserId!) ?? "—", amount: g.amount.toFixed(2), status: g.status, dueDate: dateToYmd(g.dueDate) })),
  };
}

export async function setEntryCommission(ctx: TenantContext, entryId: string, shares: { userId: string; percent: string }[], allInstallments: boolean) {
  assertCan(ctx, "finance:manage");
  const entry = await visibleFee(ctx, entryId);
  const ids = [...new Set(shares.map((s) => s.userId))];
  if (ids.length !== shares.length) throw new ValidationError("A mesma pessoa aparece duas vezes.");
  if ((await db.membership.count({ where: { organizationId: ctx.organizationId, userId: { in: ids } } })) !== ids.length) throw new ValidationError("Pessoa não encontrada neste escritório.");
  const rows = shares.map((s) => ({ userId: s.userId, percent: percentValue(s.percent, "percent") }));
  await db.$transaction(async (tx) => {
    const targets = allInstallments && entry.groupId
      ? (await tx.financeEntry.findMany({ where: { organizationId: ctx.organizationId, groupId: entry.groupId, status: { not: "CANCELED" } }, select: { id: true } })).map((e) => e.id)
      : [entry.id];
    for (const id of targets) {
      await tx.commissionShare.deleteMany({ where: { organizationId: ctx.organizationId, entryId: id } });
      if (rows.length) await tx.commissionShare.createMany({ data: rows.map((r) => ({ ...r, organizationId: ctx.organizationId, entryId: id })) });
      await syncCommissions(tx, ctx.organizationId, id, ctx.userId);
    }
    await audit({ action: "finance.commission_shares", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_entry", resourceId: entryId, metadata: { shares: rows, entries: targets.length }, meta: ctx.meta }, tx);
  });
}
