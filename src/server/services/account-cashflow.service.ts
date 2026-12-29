import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, ymdToDate } from "@/lib/dates/ymd";
import { accumulateCashflow, monthRange, signedCash, type CashflowKind } from "@/lib/finance/account-cashflow";
import { centsOf } from "@/lib/finance/chart";
import { fromCents } from "@/lib/finance/money";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { hiddenCaseIds } from "./case.service";
import { chargeGeneratedMap, chargeIssuedMap } from "./fee-charge-status.service";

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
 * Fluxo de caixa de uma conta em um mês.
 * Projetado: baixas pela data do pagamento mais o saldo em aberto pelo vencimento. Real: só baixas conciliadas
 * (marca manual ou linha do extrato), pela data do pagamento.
 * Com `includePending`, entram também os pendentes de meses anteriores (em aberto, parcial ou pago sem conciliar).
 * Baixa feita no mês entra sempre, seja qual for o vencimento: o saldo final real é o saldo inicial da conta mais
 * todas as baixas conciliadas até o fim do mês.
 */
export async function accountMonthCashflow(
  ctx: TenantContext,
  accountId: string,
  month: string,
  includePending = true,
  opts: { tx?: Tx } = {},
): Promise<AccountCashflow> {
  assertCan(ctx, "finance:read");
  const range = monthRange(month);
  if (!range) throw new ValidationError("Mês inválido.");
  const client = opts.tx ?? db;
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
    select: { amount: true, reconciledAt: true, statementLine: { select: { status: true } }, entry: { select: { kind: true } } },
  });

  let openingProjected = centsOf(account.initialBalance);
  let openingReal = openingProjected;
  for (const payment of prior) {
    const signed = signedCash(payment.entry.kind, centsOf(payment.amount));
    openingProjected += signed;
    if (paymentReconciled(payment)) openingReal += signed;
  }

  // Entra o que vence no período e tudo que teve baixa nesta conta no mês, qualquer que seja o vencimento.
  const paidInMonth = { payments: { some: { accountId, reversedAt: null, paidOn: { gte: from, lt: to } } } };
  const entries = await client.financeEntry.findMany({
    where: {
      organizationId: ctx.organizationId,
      AND: [
        visible,
        { OR: [{ accountId }, { payments: { some: { accountId, reversedAt: null } } }] },
        { OR: [{ status: { not: "CANCELED" } as const, dueDate: includePending ? { lt: to } : { gte: from, lt: to } }, paidInMonth] },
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

    const clientIds = [...new Set(entries.map((e) => e.clientId).filter((id): id is string => !!id))];
  const clients = clientIds.length
    ? await client.client.findMany({ where: { id: { in: clientIds }, organizationId: ctx.organizationId }, select: { id: true, name: true } })
    : [];
  const clientName = new Map(clients.map((c) => [c.id, c.name]));

  const sum = (payments: CashflowPayment[]) => payments.reduce((total, p) => total + centsOf(p.amount), 0n);
  const prepared = entries.flatMap((entry) => {
    const onAccount = entry.payments.filter((p) => p.accountId === accountId);
    const inMonth = onAccount.filter((p) => p.paidOn >= from && p.paidOn < to);
    const dueBefore = entry.dueDate < from;
    const remaining = centsOf(entry.amount) - centsOf(entry.paidAmount);
    // Saldo em aberto conta no mês do vencimento; o de meses anteriores, só com `includePending`.
    const open =
      (entry.status === "OPEN" || entry.status === "PARTIAL") &&
      remaining > 0n &&
      (entry.accountId === accountId || (entry.accountId == null && onAccount.length > 0)) &&
      entry.dueDate < to &&
      (!dueBefore || includePending);
    // Baixado em mês anterior e sem conciliar: o valor já está no saldo inicial; só reaparece para acompanhamento.
    const tracked = dueBefore && includePending ? sum(onAccount.filter((p) => p.paidOn < from && !paymentReconciled(p))) : 0n;

    const balanceProjected = sum(inMonth) + (open ? remaining : 0n);
    const balanceReal = sum(inMonth.filter(paymentReconciled));
    if (balanceProjected === 0n && tracked === 0n) return [];
    const projectedCents = balanceProjected === 0n ? tracked : balanceProjected;
    const realCents = balanceReal;
    const priorPending = dueBefore && includePending && pendingOnAccount(entry, remaining, onAccount);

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
  // em aberto (mesmo pago em parte) só conta cobrança ainda pagável; quitado, conta a que foi emitida
  const receivables = prepared.filter((row) => row.kind === "RECEIVABLE");
  const isOpen = (status: string) => status === "OPEN" || status === "PARTIAL";
  const [active, issued] = await Promise.all([
    chargeGeneratedMap(ctx, receivables.filter((row) => isOpen(row.status)).map((row) => row.id)),
    chargeIssuedMap(ctx, receivables.filter((row) => !isOpen(row.status)).map((row) => row.id)),
  ]);
  const charges: Record<string, boolean> = { ...active, ...issued };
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
