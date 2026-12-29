import { describe, expect, it } from "vitest";
import { canChangePaymentStatus, canChangeReconcile, cashflowStatusLabel, paymentStatusTargets, reconcileTargets } from "@/lib/finance/cashflow-status";

const write = { canWrite: true, canManage: false, hasPayments: false };
const manage = { canWrite: true, canManage: true, hasPayments: false };

describe("transições de situação no fluxo de caixa", () => {
  it("em aberto pode ir a parcial ou pago; cancelar só sem baixa e com gestão", () => {
    expect(paymentStatusTargets("OPEN", write)).toEqual(["PARTIAL", "PAID"]);
    expect(paymentStatusTargets("OPEN", manage)).toEqual(["PARTIAL", "PAID", "CANCELED"]);
    expect(paymentStatusTargets("OPEN", { ...manage, hasPayments: true })).toEqual(["PARTIAL", "PAID"]);
    expect(canChangePaymentStatus("OPEN", "CANCELED", write)).toBe(false);
  });

  it("parcial quita ou volta a aberto; pago só volta a aberto com estorno", () => {
    expect(paymentStatusTargets("PARTIAL", { ...write, hasPayments: true })).toEqual(["PAID"]);
    expect(paymentStatusTargets("PARTIAL", { ...manage, hasPayments: true })).toEqual(["PAID", "OPEN"]);
    expect(paymentStatusTargets("PAID", { ...manage, hasPayments: true })).toEqual(["OPEN"]);
    expect(canChangePaymentStatus("PAID", "PARTIAL", { ...manage, hasPayments: true })).toBe(false);
    expect(paymentStatusTargets("CANCELED", manage)).toEqual([]);
  });

  it("conciliação só depois da baixa e sem pular o pagamento", () => {
    expect(reconcileTargets({ status: "OPEN", reconciled: false, hasPayments: false, canWrite: true })).toEqual([]);
    expect(reconcileTargets({ status: "PAID", reconciled: false, hasPayments: true, canWrite: true })).toEqual(["reconciled"]);
    expect(reconcileTargets({ status: "PARTIAL", reconciled: true, hasPayments: true, canWrite: true })).toEqual(["unreconciled"]);
    expect(canChangeReconcile(false, true, { status: "OPEN", hasPayments: false, canWrite: true })).toBe(false);
    expect(canChangeReconcile(false, true, { status: "PAID", hasPayments: true, canWrite: true })).toBe(true);
  });

  it("usa Recebido no recebimento e Pago no pagamento", () => {
    expect(cashflowStatusLabel("PAID", "RECEIVABLE")).toBe("Recebido");
    expect(cashflowStatusLabel("PAID", "PAYABLE")).toBe("Pago");
    expect(cashflowStatusLabel("PARTIAL", "RECEIVABLE")).toBe("Recebido parcial");
    expect(cashflowStatusLabel("PARTIAL", "PAYABLE")).toBe("Pago parcial");
    expect(cashflowStatusLabel("OPEN", "RECEIVABLE", true)).toBe("Vencido");
    expect(cashflowStatusLabel("PARTIAL", "PAYABLE", true)).toBe("Vencido");
    expect(cashflowStatusLabel("OPEN", "PAYABLE")).toBe("Em aberto");
  });
});
