export const PAYMENT_STATUSES = ["OPEN", "PARTIAL", "PAID", "CANCELED"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = {
  OPEN: "Em aberto",
  PARTIAL: "Parcial",
  PAID: "Pago",
  CANCELED: "Cancelado",
};

/** Rótulo do fluxo de caixa: recebimento fala em receber; pagamento fala em pagar. */
export function cashflowStatusLabel(status: string, kind: "RECEIVABLE" | "PAYABLE", overdue = false) {
  if (overdue && (status === "OPEN" || status === "PARTIAL")) return "Vencido";
  if (status === "PARTIAL") return kind === "RECEIVABLE" ? "Recebido parcial" : "Pago parcial";
  if (status === "PAID") return kind === "RECEIVABLE" ? "Recebido" : "Pago";
  if (status === "CANCELED") return "Cancelado";
  if (status === "OPEN") return "Em aberto";
  return PAYMENT_STATUS_LABEL[status as PaymentStatus] ?? status;
}

/** Destinos válidos a partir da situação atual. Vencido não entra: é só o rótulo de um título em aberto atrasado. */
export function paymentStatusTargets(
  status: string,
  opts: { canWrite: boolean; canManage: boolean; hasPayments: boolean },
): PaymentStatus[] {
  if (status === "CANCELED") return [];
  if (status === "OPEN") {
    const next: PaymentStatus[] = [];
    if (opts.canWrite) next.push("PARTIAL", "PAID");
    if (opts.canManage && !opts.hasPayments) next.push("CANCELED");
    return next;
  }
  if (status === "PARTIAL") {
    const next: PaymentStatus[] = [];
    if (opts.canWrite) next.push("PAID");
    if (opts.canManage && opts.hasPayments) next.push("OPEN");
    return next;
  }
  if (status === "PAID") return opts.canManage && opts.hasPayments ? ["OPEN"] : [];
  return [];
}

export function canChangePaymentStatus(
  from: string,
  to: string,
  opts: { canWrite: boolean; canManage: boolean; hasPayments: boolean },
) {
  return paymentStatusTargets(from, opts).includes(to as PaymentStatus);
}

/** Conciliação só depois de existir baixa. Em aberto permanece não conciliado. */
export function reconcileTargets(opts: { status: string; reconciled: boolean; hasPayments: boolean; canWrite: boolean }): Array<"reconciled" | "unreconciled"> {
  if (!opts.canWrite || !opts.hasPayments || (opts.status !== "PARTIAL" && opts.status !== "PAID")) return [];
  return opts.reconciled ? ["unreconciled"] : ["reconciled"];
}

export function canChangeReconcile(
  reconciled: boolean,
  next: boolean,
  opts: { status: string; hasPayments: boolean; canWrite: boolean },
) {
  if (reconciled === next) return false;
  return reconcileTargets({ ...opts, reconciled }).includes(next ? "reconciled" : "unreconciled");
}
