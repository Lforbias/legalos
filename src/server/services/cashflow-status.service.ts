import { db } from "@/lib/db/client";
import { canChangePaymentStatus, canChangeReconcile, type PaymentStatus } from "@/lib/finance/cashflow-status";
import { todayYmd } from "@/lib/dates/ymd";
import { toCents } from "@/lib/finance/money";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseMoneyBR } from "@/lib/validation/money";
import { paymentSchema, reasonSchema } from "@/modules/finance/schemas";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { cancelEntry, getEntry, quickSettle, registerPayment, reversePayment } from "./finance.service";

async function livePayments(ctx: TenantContext, entryId: string) {
  const { entry } = await getEntry(ctx, entryId);
  const payments = await db.financePayment.findMany({
    where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
    select: { id: true, reconciledAt: true, statementLine: { select: { status: true } } },
  });
  return { entry, payments };
}

async function unmatchStatement(ctx: TenantContext, paymentId: string) {
  await db.bankStatementLine.updateMany({
    where: { organizationId: ctx.organizationId, paymentId, status: "MATCHED" },
    data: { status: "PENDING", paymentId: null, matchedEntryId: null, matchedAt: null },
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
  const { entry, payments } = await livePayments(ctx, entryId);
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
    for (const payment of payments) {
      await unmatchStatement(ctx, payment.id);
      await reversePayment(ctx, payment.id, reason);
    }
    return;
  }

  if (target === "CANCELED") {
    assertCan(ctx, "finance:manage");
    await cancelEntry(ctx, entryId, input.reason);
    return;
  }

  throw new NotFoundError("Situação não encontrada.");
}

/** Marca ou desmarca as baixas ativas. Sem extrato, grava a conciliação manual; com extrato, também devolve a linha. */
export async function changeCashflowReconcile(ctx: TenantContext, entryId: string, reconciled: boolean) {
  assertCan(ctx, "finance:write");
  const { entry, payments } = await livePayments(ctx, entryId);
  const currently = payments.length > 0 && payments.every((p) => p.reconciledAt || p.statementLine?.status === "MATCHED");
  if (!canChangeReconcile(currently, reconciled, { status: entry.status, hasPayments: payments.length > 0, canWrite: true })) {
    throw new ConflictError(payments.length === 0 ? "Concilie só depois de registrar a baixa." : "Esta mudança de conciliação não é permitida.");
  }

  if (reconciled) {
    await db.financePayment.updateMany({
      where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
      data: { reconciledAt: new Date(), reconciledById: ctx.userId },
    });
  } else {
    for (const payment of payments) await unmatchStatement(ctx, payment.id);
    await db.financePayment.updateMany({
      where: { organizationId: ctx.organizationId, entryId, reversedAt: null },
      data: { reconciledAt: null, reconciledById: null },
    });
  }
  await audit({
    action: reconciled ? "finance.payment_reconcile" : "finance.payment_unreconcile",
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    resourceType: "finance_entry",
    resourceId: entryId,
    meta: ctx.meta,
  });
}
