import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, isYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { monthRange } from "@/lib/finance/account-cashflow";
import { centsOf } from "@/lib/finance/chart";
import { cashflowStatusLabel } from "@/lib/finance/cashflow-status";
import { fromCents, isOverdue } from "@/lib/finance/money";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseSignedMoneyBR } from "@/lib/validation/money";
import { assertCan, type TenantContext } from "@/server/context";
import { accountMonthCashflow } from "./account-cashflow.service";
import { audit } from "./audit.service";
import { hiddenCaseIds } from "./case.service";
import { createEntry, registerPayment } from "./finance.service";
import { assertPeriodOpen } from "./ledger.service";
import { warnOpenCharges } from "./open-charges.service";

export type BalanceAdjustAction = "settle" | "reconcile" | "done";

export type BalanceAdjustRow = {
  id: string;
  dueDate: string;
  description: string;
  kind: "RECEIVABLE" | "PAYABLE";
  status: string;
  statusLabel: string;
  remaining: string;
  paidAmount: string;
  reconciled: boolean;
  action: BalanceAdjustAction;
};

export type BalanceAdjustPreview = {
  account: { id: string; name: string };
  cutoffDate: string;
  month: string;
  currentClosingReal: string;
  estimatedClosingReal: string;
  informedBalance: string | null;
  delta: string | null;
  settleCount: number;
  reconcileCount: number;
  rows: BalanceAdjustRow[];
};

export type BalanceAdjustResult = {
  settled: number;
  reconciled: number;
  adjustmentId: string | null;
  adjustmentKind: "RECEIVABLE" | "PAYABLE" | null;
  adjustmentAmount: string | null;
  closingReal: string;
};

function paymentReconciled(payment: { reconciledAt?: Date | null; statementLine: { status: string } | null }) {
  return Boolean(payment.reconciledAt) || payment.statementLine?.status === "MATCHED";
}

function parseCutoff(cutoffDate: string, today: string) {
  if (!isYmd(cutoffDate)) throw new ValidationError("Informe a data de corte.", { cutoffDate: ["Informe a data de corte."] });
  if (cutoffDate > today) throw new ValidationError("A data de corte não pode ser futura.", { cutoffDate: ["A data de corte não pode ser futura."] });
  const month = cutoffDate.slice(0, 7);
  if (!monthRange(month)) throw new ValidationError("Data de corte inválida.", { cutoffDate: ["Data de corte inválida."] });
  return month;
}

function parseInformed(raw: string | undefined) {
  if (raw == null || raw.trim() === "") return null;
  const parsed = parseSignedMoneyBR(raw);
  if (parsed === null) throw new ValidationError("Informe o saldo do mês.", { informedBalance: ["Informe um valor válido. Exemplo: 1.234,56"] });
  return parsed;
}

async function requireAccount(ctx: TenantContext, accountId: string, activeOnly: boolean) {
  const account = await db.financeAccount.findFirst({
    where: { id: accountId, organizationId: ctx.organizationId, deletedAt: null, ...(activeOnly ? { active: true } : {}) },
    select: { id: true, name: true, active: true },
  });
  if (!account) throw new NotFoundError(activeOnly ? "Conta não encontrada ou inativa." : "Conta não encontrada.");
  return account;
}

async function loadCandidates(ctx: TenantContext, accountId: string, cutoffDate: string) {
  const hidden = await hiddenCaseIds(ctx);
  const visible = hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};
  return db.financeEntry.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { not: "CANCELED" },
      dueDate: { lte: ymdToDate(cutoffDate) },
      AND: [visible, { OR: [{ accountId }, { payments: { some: { accountId, reversedAt: null } } }] }],
    },
    include: {
      payments: {
        where: { reversedAt: null },
        select: { id: true, accountId: true, amount: true, reconciledAt: true, statementLine: { select: { status: true } } },
      },
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

function rowAction(entry: { status: string; amount: { toString(): string }; paidAmount: { toString(): string }; accountId: string | null; payments: { accountId: string | null; amount: { toString(): string }; reconciledAt?: Date | null; statementLine: { status: string } | null }[] }, accountId: string): BalanceAdjustAction {
  const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
  const onAccount = entry.payments.filter((p) => p.accountId === accountId);
  const belongs = entry.accountId === accountId || (entry.accountId == null && onAccount.length > 0);
  if (belongs && remaining > 0n && (entry.status === "OPEN" || entry.status === "PARTIAL")) return "settle";
  const paidOnAccount = onAccount.reduce((sum, p) => sum + centsOf(p.amount), 0n);
  const reconciledOnAccount = onAccount.filter(paymentReconciled).reduce((sum, p) => sum + centsOf(p.amount), 0n);
  if (paidOnAccount > 0n && reconciledOnAccount < paidOnAccount) return "reconcile";
  if (entry.payments.some((p) => !paymentReconciled(p))) return "reconcile";
  return "done";
}

/** Prévia: movimentos até a data de corte, saldo real atual e o saldo estimado depois de quitar e conciliar. */
export async function previewFinanceBalanceAdjust(
  ctx: TenantContext,
  input: { accountId: string; cutoffDate: string; informedBalance?: string },
): Promise<BalanceAdjustPreview> {
  assertCan(ctx, "finance:read");
  const today = todayYmd(ctx.timezone);
  const month = parseCutoff(input.cutoffDate, today);
  const informed = parseInformed(input.informedBalance);
  const account = await requireAccount(ctx, input.accountId, false);
  await assertPeriodOpen(ctx.organizationId, input.cutoffDate);
  const [candidates, current, estimated] = await Promise.all([
    loadCandidates(ctx, account.id, input.cutoffDate),
    accountMonthCashflow(ctx, account.id, month, true),
    accountMonthCashflow(ctx, account.id, month, true, { simulateSettleUntil: input.cutoffDate }),
  ]);
  const rows: BalanceAdjustRow[] = candidates.map((entry) => {
    const dueDate = dateToYmd(entry.dueDate);
    const overdue = isOverdue(entry.status, dueDate, today);
    const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
    const onAccount = entry.payments.filter((p) => p.accountId === account.id);
    const paidOnAccount = onAccount.reduce((sum, p) => sum + centsOf(p.amount), 0n);
    const reconciledOnAccount = onAccount.filter(paymentReconciled).reduce((sum, p) => sum + centsOf(p.amount), 0n);
    return {
      id: entry.id,
      dueDate,
      description: entry.description,
      kind: entry.kind as "RECEIVABLE" | "PAYABLE",
      status: entry.status,
      statusLabel: cashflowStatusLabel(entry.status, entry.kind as "RECEIVABLE" | "PAYABLE", overdue),
      remaining: fromCents(remaining > 0n ? remaining : 0n),
      paidAmount: fromCents(centsOf(entry.paidAmount)),
      reconciled: paidOnAccount > 0n && reconciledOnAccount === paidOnAccount,
      action: rowAction(entry, account.id),
    };
  });
  const estimatedClosingReal = estimated.closingReal;
  const delta = informed === null ? null : fromCents(centsOf(informed) - centsOf(estimatedClosingReal));
  return {
    account: { id: account.id, name: account.name },
    cutoffDate: input.cutoffDate,
    month,
    currentClosingReal: current.closingReal,
    estimatedClosingReal,
    informedBalance: informed,
    delta,
    settleCount: rows.filter((r) => r.action === "settle").length,
    reconcileCount: rows.filter((r) => r.action === "settle" || r.action === "reconcile").length,
    rows,
  };
}

async function reconcileEntry(ctx: TenantContext, entryId: string, tx: Tx) {
  const payments = await tx.financePayment.findMany({
    where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
    select: { id: true, reconciledAt: true, statementLine: { select: { status: true } } },
  });
  if (!payments.length) return false;
  if (payments.every((p) => paymentReconciled(p))) return false;
  await tx.financePayment.updateMany({
    where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
    data: { reconciledAt: new Date(), reconciledById: ctx.userId },
  });
  await audit({
    action: "finance.payment_reconcile",
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    resourceType: "finance_entry",
    resourceId: entryId,
    meta: ctx.meta,
  }, tx);
  return true;
}

/** Quita e concilia até a data de corte e lança o acerto para o saldo informado, tudo na mesma transação. */
export async function executeFinanceBalanceAdjust(
  ctx: TenantContext,
  input: { accountId: string; cutoffDate: string; informedBalance: string; checked: boolean },
): Promise<BalanceAdjustResult> {
  assertCan(ctx, "finance:write");
  if (!input.checked) throw new ValidationError("Confirme o acerto antes de gravar.", { checked: ["Confirme o acerto antes de gravar."] });
  const today = todayYmd(ctx.timezone);
  const month = parseCutoff(input.cutoffDate, today);
  const informed = parseInformed(input.informedBalance);
  if (informed === null) throw new ValidationError("Informe o saldo do mês.", { informedBalance: ["Informe o saldo do mês."] });
  const account = await requireAccount(ctx, input.accountId, true);
  await assertPeriodOpen(ctx.organizationId, input.cutoffDate);

  const settledIds: string[] = [];
  const result = await db.$transaction(async (tx) => {
    const hidden = await hiddenCaseIds(ctx, tx);
    const visible = hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};
    const candidates = await tx.financeEntry.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: { not: "CANCELED" },
        dueDate: { lte: ymdToDate(input.cutoffDate) },
        AND: [visible, { OR: [{ accountId: account.id }, { payments: { some: { accountId: account.id, reversedAt: null } } }] }],
      },
      select: { id: true, status: true, amount: true, paidAmount: true, accountId: true, kind: true, payments: { where: { reversedAt: null }, select: { accountId: true } } },
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });

    let settled = 0;
    let reconciled = 0;
    for (const entry of candidates) {
      const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
      const onAccount = entry.payments.filter((p) => p.accountId === account.id);
      const belongs = entry.accountId === account.id || (entry.accountId == null && onAccount.length > 0);
      if (belongs && remaining > 0n && (entry.status === "OPEN" || entry.status === "PARTIAL")) {
        await registerPayment(ctx, entry.id, {
          amount: fromCents(remaining),
          paidOn: input.cutoffDate,
          accountId: account.id,
          method: "",
          note: `Acerto financeiro até ${input.cutoffDate}`,
        }, tx);
        settled += 1;
        settledIds.push(entry.id);
      }
      if (await reconcileEntry(ctx, entry.id, tx)) reconciled += 1;
    }

    const flow = await accountMonthCashflow(ctx, account.id, month, true, { tx });
    const delta = centsOf(informed) - centsOf(flow.closingReal);
    let adjustmentId: string | null = null;
    let adjustmentKind: "RECEIVABLE" | "PAYABLE" | null = null;
    let adjustmentAmount: string | null = null;
    if (delta !== 0n) {
      adjustmentKind = delta > 0n ? "RECEIVABLE" : "PAYABLE";
      adjustmentAmount = fromCents(delta > 0n ? delta : -delta);
      const created = await createEntry(ctx, {
        kind: adjustmentKind,
        type: "OTHER",
        description: "Acerto financeiro",
        amount: adjustmentAmount,
        issueDate: input.cutoffDate,
        dueDate: input.cutoffDate,
        accountId: account.id,
        categoryId: "",
        costCenterId: "",
        clientId: "",
        caseId: "",
        counterparty: "",
        notes: `Ajuste do saldo real de ${month} para ${informed}.`,
        installments: "1",
      }, tx);
      adjustmentId = created.id;
      await registerPayment(ctx, created.id, {
        amount: adjustmentAmount,
        paidOn: input.cutoffDate,
        accountId: account.id,
        method: "",
        note: "Acerto financeiro",
      }, tx);
      await reconcileEntry(ctx, created.id, tx);
    }

    const after = await accountMonthCashflow(ctx, account.id, month, true, { tx });
    if (centsOf(after.closingReal) !== centsOf(informed)) {
      throw new ConflictError("O saldo real do mês não fechou no valor informado. Recarregue e tente de novo.");
    }

    await audit({
      action: "finance.balance_adjust",
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      resourceType: "finance_account",
      resourceId: account.id,
      metadata: { cutoffDate: input.cutoffDate, informedBalance: informed, settled, reconciled, adjustmentId, adjustmentAmount, closingReal: after.closingReal },
      meta: ctx.meta,
    }, tx);

    return { settled, reconciled, adjustmentId, adjustmentKind, adjustmentAmount, closingReal: after.closingReal };
  }, { timeout: 120_000, maxWait: 15_000 });

  for (const id of settledIds) await warnOpenCharges(ctx.organizationId, id, ctx.userId);
  return result;
}
