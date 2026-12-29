import { db, type Tx } from "@/lib/db/client";
import { canChangePaymentStatus, canChangeReconcile, type PaymentStatus } from "@/lib/finance/cashflow-status";
import { dateToYmd, todayYmd } from "@/lib/dates/ymd";
import { toCents } from "@/lib/finance/money";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseMoneyBR } from "@/lib/validation/money";
import { paymentSchema, reasonSchema } from "@/modules/finance/schemas";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { cancelEntry, getEntry, quickSettle, registerPayment, reversePayment } from "./finance.service";
import { assertPeriodOpen } from "./ledger.service";

async function livePayments(ctx: TenantContext, entryId: string, tx: Tx | typeof db = db) {
  return tx.financePayment.findMany({
    where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, paidOn: true, reconciledAt: true, statementLine: { select: { status: true } } },
  });
}

/** Estorna todas as baixas ativas numa só transação: ou volta tudo (baixa, extrato e conciliação), ou nada muda. */
async function reverseAllPayments(ctx: TenantContext, entryId: string, reason: string) {
  await db.$transaction(async (tx) => {
    for (const payment of await livePayments(ctx, entryId, tx)) {
      await reversePayment(ctx, payment.id, reason, tx);
      await tx.bankStatementLine.updateMany({
        where: { organizationId: ctx.organizationId, paymentId: payment.id, status: "MATCHED" },
        data: { status: "PENDING", paymentId: null, matchedEntryId: null, matchedAt: null },
      });
      await tx.financePayment.updateMany({
        where: { id: payment.id, organizationId: ctx.organizationId },
        data: { reconciledAt: null, reconciledById: null },
      });
    }
  });
}

/** Troca a situação de pagamento só pelos destinos permitidos, usando baixa, estorno e cancelamento já existentes. */
export async function changeCashflowPaymentStatus(
  ctx: TenantContext,
  entryId: string,
  target: PaymentStatus,
  input: { amount?: string; accountId?: string; reason?: string } = {},
) {
  if (target === "PAID" || target === "PARTIAL") assertCan(ctx, "finance:write");
  if (target === "OPEN" || target === "CANCELED") assertCan(ctx, "finance:manage");
  const { entry } = await getEntry(ctx, entryId); // respeita o sigilo do processo
  const payments = await livePayments(ctx, entryId);
  const opts = { canWrite: can(ctx, "finance:write"), canManage: can(ctx, "finance:manage"), hasPayments: payments.length > 0 };
  if (!canChangePaymentStatus(entry.status, target, opts)) {
    throw new ConflictError("Esta mudança de situação não é permitida a partir do status atual.");
  }

  if (target === "PAID") {
    assertCan(ctx, "finance:write");
    await quickSettle(ctx, entryId, input.accountId || entry.accountId);
    return;
  }

  if (target === "PARTIAL") {
    assertCan(ctx, "finance:write");
    const remaining = (toCents(entry.amount.toString()) ?? 0n) - (toCents(entry.paidAmount.toString()) ?? 0n);
    const parsed = parseMoneyBR(input.amount ?? "");
    const cents = parsed ? toCents(parsed) : null;
    if (cents === null || cents <= 0n) throw new ValidationError("Informe o valor da baixa parcial.", { amount: ["Informe o valor da baixa parcial."] });
    if (cents >= remaining) throw new ValidationError("Para quitar o saldo, mude a situação para Pago.", { amount: ["Para quitar o saldo, mude a situação para Pago."] });
    const accountId = input.accountId || entry.accountId;
    if (!accountId) throw new ValidationError("Escolha a conta.", { accountId: ["Escolha a conta."] });
    await registerPayment(ctx, entryId, paymentSchema.parse({
      amount: (input.amount ?? "").includes(",") ? input.amount : parsed!.replace(".", ","),
      paidOn: todayYmd(ctx.timezone),
      accountId,
      method: "",
      note: "",
    }));
    return;
  }

  if (target === "OPEN") {
    assertCan(ctx, "finance:manage");
    const { reason } = reasonSchema.parse({ reason: input.reason });
    await reverseAllPayments(ctx, entryId, reason);
    return;
  }

  if (target === "CANCELED") {
    assertCan(ctx, "finance:manage");
    await cancelEntry(ctx, entryId, input.reason);
    return;
  }

  throw new NotFoundError("Situação não encontrada.");
}

/**
 * Conciliação manual das baixas ativas, respeitando o mês fechado da data de cada baixa alterada.
 * A baixa que veio do extrato já está conciliada pela linha e só se desfaz com estorno: soltar a linha mantendo a
 * baixa deixaria a linha livre para ser lançada de novo, contando o mesmo dinheiro duas vezes.
 */
export async function changeCashflowReconcile(ctx: TenantContext, entryId: string, reconciled: boolean) {
  assertCan(ctx, "finance:write");
  const { entry } = await getEntry(ctx, entryId);
  await db.$transaction(async (tx) => {
    const payments = await livePayments(ctx, entryId, tx);
    const fromStatement = (p: (typeof payments)[number]) => p.statementLine?.status === "MATCHED";
    const currently = payments.length > 0 && payments.every((p) => p.reconciledAt || fromStatement(p));
    if (!canChangeReconcile(currently, reconciled, { status: entry.status, hasPayments: payments.length > 0, canWrite: true })) {
      throw new ConflictError(payments.length === 0 ? "Concilie só depois de registrar a baixa." : "Esta mudança de conciliação não é permitida.");
    }

    const changing = payments.filter((p) => !fromStatement(p) && Boolean(p.reconciledAt) !== reconciled);
    if (changing.length === 0) {
      throw new ConflictError("Esta baixa veio do extrato bancário. Para desfazer, mude a situação para Em aberto (estorno): a linha do extrato volta para pendente.");
    }
    for (const payment of changing) await assertPeriodOpen(ctx.organizationId, dateToYmd(payment.paidOn), tx);

    await tx.financePayment.updateMany({
      where: { organizationId: ctx.organizationId, id: { in: changing.map((p) => p.id) }, reversedAt: null },
      data: reconciled ? { reconciledAt: new Date(), reconciledById: ctx.userId } : { reconciledAt: null, reconciledById: null },
    });
    await audit({
      action: reconciled ? "finance.payment_reconcile" : "finance.payment_unreconcile",
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      resourceType: "finance_entry",
      resourceId: entryId,
      meta: ctx.meta,
    }, tx);
  });
}
