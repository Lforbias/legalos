import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, isYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { monthRange, signedCash, type CashflowKind } from "@/lib/finance/account-cashflow";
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
  /** Quanto entra no saldo real do mês se o movimento for escolhido (com sinal; "0.00" quando não há o que fazer). */
  realEffect: string;
};

export type BalanceAdjustPreview = {
  account: { id: string; name: string };
  cutoffDate: string;
  month: string;
  currentClosingReal: string;
  /** Saldo real do mês sem escolher nenhum movimento; some o `realEffect` das linhas escolhidas. */
  baseClosingReal: string;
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

/** Meses fechados: o que foi pago neles não muda pelo acerto. */
async function closedMonths(ctx: TenantContext, client: Tx | typeof db = db) {
  const periods = await client.accountingPeriod.findMany({ where: { organizationId: ctx.organizationId, status: "CLOSED" }, select: { month: true } });
  return new Set(periods.map((p) => p.month));
}

/** Vencidos até o corte e, qualquer que seja o vencimento, o que já foi pago na conta até o fim do mês e falta conciliar. */
async function loadCandidates(ctx: TenantContext, accountId: string, cutoffDate: string, client: Tx | typeof db = db) {
  const monthEnd = ymdToDate(monthRange(cutoffDate.slice(0, 7))!.to);
  const hidden = await hiddenCaseIds(ctx, client);
  const visible = hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};
  return client.financeEntry.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { not: "CANCELED" },
      AND: [
        visible,
        { OR: [{ accountId }, { payments: { some: { accountId, reversedAt: null } } }] },
        { OR: [{ dueDate: { lte: ymdToDate(cutoffDate) } }, { payments: { some: { accountId, reversedAt: null, reconciledAt: null, paidOn: { lt: monthEnd } } } }] },
      ],
    },
    include: {
      payments: {
        where: { reversedAt: null },
        select: { id: true, accountId: true, amount: true, paidOn: true, reconciledAt: true, statementLine: { select: { status: true } } },
      },
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

type Candidate = Awaited<ReturnType<typeof loadCandidates>>[number];

/**
 * O que o acerto faz com um movimento, sempre limitado à conta escolhida. Baixas pagas depois do mês do corte
 * não entram no saldo daquele mês e por isso não são conciliadas aqui.
 */
function planEntry(entry: Candidate, accountId: string, cutoffDate: string, closed: Set<string>) {
  const monthEnd = ymdToDate(monthRange(cutoffDate.slice(0, 7))!.to);
  const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
  const onAccount = entry.payments.filter((p) => p.accountId === accountId);
  const belongs = entry.accountId === accountId || (entry.accountId == null && onAccount.length > 0);
  const settle = dateToYmd(entry.dueDate) <= cutoffDate && belongs && remaining > 0n && (entry.status === "OPEN" || entry.status === "PARTIAL");
  const pending = onAccount.filter((p) => !paymentReconciled(p) && p.paidOn < monthEnd && !closed.has(dateToYmd(p.paidOn).slice(0, 7)));
  const action: BalanceAdjustAction = settle ? "settle" : pending.length ? "reconcile" : "done";
  const effect = pending.reduce((sum, p) => sum + centsOf(p.amount), settle ? remaining : 0n);
  return { action, remaining, onAccount, pendingIds: pending.map((p) => p.id), effectCents: signedCash(entry.kind as CashflowKind, effect) };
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
  const [candidates, closed, current] = await Promise.all([
    loadCandidates(ctx, account.id, input.cutoffDate),
    closedMonths(ctx),
    accountMonthCashflow(ctx, account.id, month, true),
  ]);
  let estimatedCents = centsOf(current.closingReal);
  // vencimento depois do corte só aparece quando há baixa a conciliar
  const listed = candidates.filter((entry) => dateToYmd(entry.dueDate) <= input.cutoffDate || planEntry(entry, account.id, input.cutoffDate, closed).action !== "done");
  const rows: BalanceAdjustRow[] = listed.map((entry) => {
    const dueDate = dateToYmd(entry.dueDate);
    const overdue = isOverdue(entry.status, dueDate, today);
    const { action, remaining, onAccount, effectCents } = planEntry(entry, account.id, input.cutoffDate, closed);
    estimatedCents += effectCents;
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
      action,
      realEffect: fromCents(effectCents),
    };
  });
  const estimatedClosingReal = fromCents(estimatedCents);
  const delta = informed === null ? null : fromCents(centsOf(informed) - estimatedCents);
  return {
    account: { id: account.id, name: account.name },
    cutoffDate: input.cutoffDate,
    month,
    currentClosingReal: current.closingReal,
    baseClosingReal: current.closingReal,
    estimatedClosingReal,
    informedBalance: informed,
    delta,
    settleCount: rows.filter((r) => r.action === "settle").length,
    reconcileCount: rows.filter((r) => r.action === "settle" || r.action === "reconcile").length,
    rows,
  };
}

/**
 * O saldo do acerto só vale se enxergar todo o dinheiro da conta: com baixa de processo sigiloso fora da visão de quem
 * acerta, o ajuste lançaria esse valor uma segunda vez.
 */
async function assertSeesWholeAccount(ctx: TenantContext, accountId: string, monthEnd: Date, tx: Tx) {
  const hidden = await hiddenCaseIds(ctx, tx);
  if (!hidden.length) return;
  const unseen = await tx.financePayment.count({
    where: { organizationId: ctx.organizationId, accountId, reversedAt: null, paidOn: { lt: monthEnd }, entry: { caseId: { in: hidden } } },
  });
  if (unseen) throw new ConflictError("Esta conta tem movimentos de processo sigiloso que você não vê. O acerto precisa ser feito por quem administra o escritório.");
}

/** Concilia as baixas indicadas que ainda não estão conciliadas; `reconciledAt` preenchido fica como está. */
async function reconcileEntry(ctx: TenantContext, entryId: string, ids: string[], tx: Tx) {
  if (!ids.length) return false;
  await tx.financePayment.updateMany({
    where: { organizationId: ctx.organizationId, id: { in: ids }, reconciledAt: null, reversedAt: null },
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

/** Quita e concilia os movimentos escolhidos e lança o acerto para o saldo informado, tudo na mesma transação. */
export async function executeFinanceBalanceAdjust(
  ctx: TenantContext,
  input: { accountId: string; cutoffDate: string; informedBalance: string; checked: boolean; entryIds: string[] },
): Promise<BalanceAdjustResult> {
  // as duas: o acerto administra o saldo e também cria lançamento e registra baixa
  assertCan(ctx, "finance:manage");
  assertCan(ctx, "finance:write");
  if (!input.checked) throw new ValidationError("Confirme o acerto antes de gravar.", { checked: ["Confirme o acerto antes de gravar."] });
  const today = todayYmd(ctx.timezone);
  const month = parseCutoff(input.cutoffDate, today);
  const informed = parseInformed(input.informedBalance);
  if (informed === null) throw new ValidationError("Informe o saldo do mês.", { informedBalance: ["Informe o saldo do mês."] });
  const account = await requireAccount(ctx, input.accountId, true);
  await assertPeriodOpen(ctx.organizationId, input.cutoffDate);

  const monthEnd = ymdToDate(monthRange(month)!.to);
  const chosen = new Set(input.entryIds);
  const settledIds: string[] = [];
  const result = await db.$transaction(async (tx) => {
    // um acerto por conta de cada vez: dois envios simultâneos não lançam o ajuste em dobro
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`balance-adjust:${account.id}`}))`;
    await assertSeesWholeAccount(ctx, account.id, monthEnd, tx);
    const closed = await closedMonths(ctx, tx);
    const candidates = await loadCandidates(ctx, account.id, input.cutoffDate, tx);
    const selected = candidates
      .filter((entry) => chosen.has(entry.id))
      .map((entry) => ({ id: entry.id, ...planEntry(entry, account.id, input.cutoffDate, closed) }))
      .filter((plan) => plan.action !== "done");
    if (selected.length !== chosen.size) {
      const message = "Algum movimento escolhido não está mais disponível para este acerto. Recarregue a página e escolha de novo.";
      throw new ValidationError(message, { entryIds: [message] });
    }

    let settled = 0;
    let reconciled = 0;
    for (const plan of selected) {
      const toReconcile = [...plan.pendingIds];
      if (plan.action === "settle") {
        const payment = await registerPayment(ctx, plan.id, {
          amount: fromCents(plan.remaining),
          paidOn: input.cutoffDate,
          accountId: account.id,
          method: "",
          note: `Acerto financeiro até ${input.cutoffDate}`,
        }, tx);
        toReconcile.push(payment.id);
        settled += 1;
        settledIds.push(plan.id);
      }
      if (await reconcileEntry(ctx, plan.id, toReconcile, tx)) reconciled += 1;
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
      const payment = await registerPayment(ctx, created.id, {
        amount: adjustmentAmount,
        paidOn: input.cutoffDate,
        accountId: account.id,
        method: "",
        note: "Acerto financeiro",
      }, tx);
      await reconcileEntry(ctx, created.id, [payment.id], tx);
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
      metadata: { cutoffDate: input.cutoffDate, informedBalance: informed, selected: chosen.size, settled, reconciled, adjustmentId, adjustmentAmount, closingReal: after.closingReal },
      meta: ctx.meta,
    }, tx);

    return { settled, reconciled, adjustmentId, adjustmentKind, adjustmentAmount, closingReal: after.closingReal };
  }, { timeout: 120_000, maxWait: 15_000 });

  // registerPayment dentro de transação não avisa sobre boleto/Pix ainda abertos: o aviso é feito após o commit
  for (const id of settledIds) await warnOpenCharges(ctx.organizationId, id, ctx.userId);
  return result;
}
