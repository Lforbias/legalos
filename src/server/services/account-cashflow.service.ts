import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, ymdToDate } from "@/lib/dates/ymd";
import { accumulateCashflow, monthRange, signedCash, type CashflowKind } from "@/lib/finance/account-cashflow";
import { centsOf } from "@/lib/finance/chart";
import { fromCents } from "@/lib/finance/money";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { hiddenCaseIds } from "./case.service";
import { chargeGeneratedMap } from "./fee-charge-status.service";

export type AccountCashflowRow = {
  id: string;
  dueDate: string;
  description: string;
  kind: CashflowKind;
  clientId: string | null;
  clientName: string | null;
  counterparty: string | null;
  status: string;
  accountId: string | null;
  remaining: string;
  paidAmount: string;
  hasPayments: boolean;
  projectedAmount: string;
  realAmount: string;
  reconciled: boolean;
  priorPending: boolean;
  chargeGenerated: boolean;
  projectedAccumulated: string;
  realAccumulated: string;
};

export type AccountCashflow = {
  account: { id: string; name: string };
  month: string;
  includePending: boolean;
  openingProjected: string;
  openingReal: string;
  closingProjected: string;
  closingReal: string;
  rows: AccountCashflowRow[];
};

function paymentReconciled(payment: { reconciledAt?: Date | null; statementLine: { status: string } | null }) {
  return Boolean(payment.reconciledAt) || payment.statementLine?.status === "MATCHED";
}

type CashflowPayment = {
  accountId: string | null;
  amount: { toString(): string } | string;
  paidOn: Date;
  reconciledAt?: Date | null;
  statementLine: { status: string } | null;
};

/** Prévia do acerto: quita o saldo na data de corte e trata as baixas como conciliadas, sem gravar. */
function simulateSettle<T extends { dueDate: Date; status: string; amount: { toString(): string }; paidAmount: { toString(): string }; accountId: string | null; payments: CashflowPayment[] }>(
  entry: T,
  accountId: string,
  cutoff: Date | null,
): T {
  if (!cutoff || entry.dueDate > cutoff) return entry;
  const onAccount = entry.payments.filter((p) => p.accountId === accountId);
  const belongs = entry.accountId === accountId || (entry.accountId == null && onAccount.length > 0);
  if (!belongs && onAccount.length === 0) return entry;
  const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
  const payments = entry.payments.map((p) => ({ ...p, reconciledAt: p.reconciledAt ?? cutoff }));
  if (belongs && remaining > 0n && (entry.status === "OPEN" || entry.status === "PARTIAL")) {
    payments.push({ accountId, amount: fromCents(remaining), paidOn: cutoff, reconciledAt: cutoff, statementLine: null });
    return { ...entry, status: "PAID", paidAmount: entry.amount, payments };
  }
  return { ...entry, payments };
}

function pendingOnAccount(
  entry: { status: string },
  remaining: bigint,
  onAccount: { amount: { toString(): string }; reconciledAt?: Date | null; statementLine: { status: string } | null }[],
) {
  if (entry.status === "OPEN" || entry.status === "PARTIAL" || remaining > 0n) return true;
  const paid = onAccount.reduce((sum, p) => sum + centsOf(p.amount), 0n);
  const reconciled = onAccount.filter(paymentReconciled).reduce((sum, p) => sum + centsOf(p.amount), 0n);
  return paid > reconciled;
}

/**
 * Fluxo de caixa de uma conta em um mês, pelos vencimentos.
 * Projetado: todos os movimentos da conta. Real: só baixas conciliadas (marca manual ou linha do extrato).
 * Com `includePending`, entram também os pendentes de meses anteriores (em aberto, parcial ou pago sem conciliar).
 */
export async function accountMonthCashflow(
  ctx: TenantContext,
  accountId: string,
  month: string,
  includePending = true,
  opts: { tx?: Tx; simulateSettleUntil?: string } = {},
): Promise<AccountCashflow> {
  assertCan(ctx, "finance:read");
  const range = monthRange(month);
  if (!range) throw new ValidationError("Mês inválido.");
  const client = opts.tx ?? db;
  const simulateUntil = opts.simulateSettleUntil ? ymdToDate(opts.simulateSettleUntil) : null;
  const account = await client.financeAccount.findFirst({
    where: { id: accountId, organizationId: ctx.organizationId, deletedAt: null },
    select: { id: true, name: true, initialBalance: true },
  });
  if (!account) throw new NotFoundError("Conta não encontrada.");

  const from = ymdToDate(range.from);
  const to = ymdToDate(range.to);
  const hidden = await hiddenCaseIds(ctx, client);
  const visible = hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};

  const prior = await client.financePayment.findMany({
    where: { organizationId: ctx.organizationId, accountId, reversedAt: null, paidOn: { lt: from }, entry: visible },
    select: { amount: true, reconciledAt: true, statementLine: { select: { status: true } }, entry: { select: { kind: true, dueDate: true } } },
  });

  let openingProjected = centsOf(account.initialBalance);
  let openingReal = openingProjected;
  for (const payment of prior) {
    const signed = signedCash(payment.entry.kind, centsOf(payment.amount));
    openingProjected += signed;
    const reconciled = paymentReconciled(payment) || Boolean(simulateUntil && payment.entry.dueDate <= simulateUntil);
    if (reconciled) openingReal += signed;
  }

  const loaded = await client.financeEntry.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: { not: "CANCELED" },
      dueDate: includePending ? { lt: to } : { gte: from, lt: to },
      AND: [
        visible,
        { OR: [{ accountId }, { payments: { some: { accountId, reversedAt: null } } }] },
      ],
    },
    include: {
      payments: {
        where: { reversedAt: null },
        select: { accountId: true, amount: true, paidOn: true, reconciledAt: true, statementLine: { select: { status: true } } },
      },
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const entries = loaded.map((entry) => simulateSettle(entry, accountId, simulateUntil));
  const clientIds = [...new Set(entries.map((e) => e.clientId).filter((id): id is string => !!id))];
  const clients = clientIds.length
    ? await client.client.findMany({ where: { id: { in: clientIds }, organizationId: ctx.organizationId }, select: { id: true, name: true } })
    : [];
  const clientName = new Map(clients.map((c) => [c.id, c.name]));

  const prepared = entries.flatMap((entry) => {
    const onAccount = entry.payments.filter((p) => p.accountId === accountId);
    const priorPending = entry.dueDate < from;
    const paidSince = onAccount.filter((p) => p.paidOn >= from).reduce((sum, p) => sum + centsOf(p.amount), 0n);
    const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
    const remainingHere = remaining > 0n && (entry.accountId === accountId || (entry.accountId == null && onAccount.length > 0));
    const unreconciledPaid = onAccount.filter((p) => !paymentReconciled(p)).reduce((sum, p) => sum + centsOf(p.amount), 0n);
    if (priorPending && !includePending) return [];
    if (priorPending && !pendingOnAccount(entry, remaining, onAccount)) return [];

    const monthProjected = paidSince + (remainingHere ? remaining : 0n);
    const monthReal = onAccount.filter((p) => p.paidOn >= from && paymentReconciled(p)).reduce((sum, p) => sum + centsOf(p.amount), 0n);
    // Pendente já baixado em mês anterior: o caixa projetado já está no saldo inicial; só reaparece para acompanhamento.
    const projectedCents = priorPending && remaining === 0n ? unreconciledPaid : monthProjected;
    const realCents = priorPending && remaining === 0n ? 0n : monthReal;
    const balanceProjected = priorPending && remaining === 0n ? 0n : monthProjected;
    const balanceReal = priorPending && remaining === 0n ? 0n : monthReal;
    if (!priorPending && projectedCents === 0n && realCents === 0n) return [];
    if (priorPending && projectedCents === 0n && remaining === 0n && unreconciledPaid === 0n) return [];

    const paidOnAccount = onAccount.reduce((sum, p) => sum + centsOf(p.amount), 0n);
    const reconciledOnAccount = onAccount.filter(paymentReconciled).reduce((sum, p) => sum + centsOf(p.amount), 0n);
    return [{
      id: entry.id,
      dueDate: dateToYmd(entry.dueDate),
      description: entry.description,
      kind: entry.kind as CashflowKind,
      clientId: entry.clientId,
      clientName: entry.clientId ? (clientName.get(entry.clientId) ?? null) : null,
      counterparty: entry.counterparty,
      status: entry.status,
      accountId: entry.accountId,
      remaining: fromCents(remaining > 0n ? remaining : 0n),
      paidAmount: fromCents(centsOf(entry.paidAmount)),
      hasPayments: onAccount.length > 0 || centsOf(entry.paidAmount) > 0n,
      projectedCents,
      realCents,
      balanceProjected,
      balanceReal,
      reconciled: paidOnAccount > 0n && reconciledOnAccount === paidOnAccount,
      priorPending,
    }];
  });

  const accumulated = accumulateCashflow(openingProjected, openingReal, prepared.map((row) => ({ kind: row.kind, projectedCents: row.balanceProjected, realCents: row.balanceReal })));
  const charges = await chargeGeneratedMap(ctx, prepared.filter((row) => row.kind === "RECEIVABLE").map((row) => row.id));
  const rows: AccountCashflowRow[] = prepared.map((row, i) => ({
    id: row.id,
    dueDate: row.dueDate,
    description: row.description,
    kind: row.kind,
    clientId: row.clientId,
    clientName: row.clientName,
    counterparty: row.counterparty,
    status: row.status,
    accountId: row.accountId,
    remaining: row.remaining,
    paidAmount: row.paidAmount,
    hasPayments: row.hasPayments,
    projectedAmount: fromCents(row.projectedCents),
    realAmount: fromCents(row.realCents),
    reconciled: row.reconciled,
    priorPending: row.priorPending,
    chargeGenerated: Boolean(charges[row.id]),
    projectedAccumulated: accumulated[i]!.projectedAccumulated,
    realAccumulated: accumulated[i]!.realAccumulated,
  }));

  const last = accumulated.at(-1);
  return {
    account: { id: account.id, name: account.name },
    month,
    includePending,
    openingProjected: fromCents(openingProjected),
    openingReal: fromCents(openingReal),
    closingProjected: last?.projectedAccumulated ?? fromCents(openingProjected),
    closingReal: last?.realAccumulated ?? fromCents(openingReal),
    rows,
  };
}
