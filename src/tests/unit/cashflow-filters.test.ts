import { describe, expect, it } from "vitest";
import { cashflowClientOptions, cashflowReconcileFilter, cashflowStatusFilter, cashflowSupplierOptions, filterCashflowRows, onlyCashflowAccount, shiftMonth } from "@/lib/finance/cashflow-filters";

const today = "2026-11-20";
const rows = [
  { id: "1", status: "OPEN", dueDate: "2026-11-25", reconciled: false, kind: "RECEIVABLE" as const, clientId: "c1", clientName: "Ana", counterparty: null },
  { id: "2", status: "OPEN", dueDate: "2026-11-10", reconciled: false, kind: "PAYABLE" as const, clientId: "c1", clientName: "Ana", counterparty: "Imobiliária" },
  { id: "3", status: "PARTIAL", dueDate: "2026-11-12", reconciled: false, kind: "RECEIVABLE" as const, clientId: "c2", clientName: "Bruno", counterparty: "Bruno" },
  { id: "4", status: "PAID", dueDate: "2026-11-15", reconciled: true, kind: "RECEIVABLE" as const, clientId: "c1", clientName: "Ana", counterparty: null },
  { id: "5", status: "PAID", dueDate: "2026-11-18", reconciled: false, kind: "PAYABLE" as const, clientId: null, clientName: null, counterparty: "Imobiliária" },
];

describe("filtros do fluxo de caixa", () => {
  it("reconhece só os valores previstos", () => {
    expect(cashflowStatusFilter("pago")).toBe("pago");
    expect(cashflowStatusFilter("xyz")).toBe("todos");
    expect(cashflowReconcileFilter("nao")).toBe("nao");
    expect(cashflowReconcileFilter("")).toBe("todos");
  });

  it("separa aberto, vencido, parcial e pago/recebido", () => {
    expect(filterCashflowRows(rows, { status: "aberto", reconcile: "todos", clientId: "", supplier: "" }, today).map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(filterCashflowRows(rows, { status: "vencido", reconcile: "todos", clientId: "", supplier: "" }, today).map((r) => r.id)).toEqual(["2", "3"]);
    expect(filterCashflowRows(rows, { status: "parcial", reconcile: "todos", clientId: "", supplier: "" }, today).map((r) => r.id)).toEqual(["3"]);
    expect(filterCashflowRows(rows, { status: "pago", reconcile: "todos", clientId: "", supplier: "" }, today).map((r) => r.id)).toEqual(["4", "5"]);
  });

  it("combina conciliação, cliente e fornecedor", () => {
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "conciliado", clientId: "", supplier: "" }, today).map((r) => r.id)).toEqual(["4"]);
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "nao", clientId: "c1", supplier: "" }, today).map((r) => r.id)).toEqual(["1", "2"]);
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "Imobiliária" }, today).map((r) => r.id)).toEqual(["2", "5"]);
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "todos", clientId: "c1", supplier: "Imobiliária" }, today).map((r) => r.id)).toEqual(["2"]);
  });

  it("lista clientes e fornecedores presentes no fluxo", () => {
    expect(cashflowClientOptions(rows)).toEqual([{ id: "c1", name: "Ana" }, { id: "c2", name: "Bruno" }]);
    expect(cashflowSupplierOptions(rows)).toEqual(["Imobiliária"]);
  });

  it("anda um mês para trás e para a frente, virando o ano", () => {
    expect(shiftMonth("2026-11", 1)).toBe("2026-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(shiftMonth("2026-03", -1)).toBe("2026-02");
  });

  it("escolhe a conta sozinho só quando não há dúvida", () => {
    expect(onlyCashflowAccount([])).toBe("");
    expect(onlyCashflowAccount([{ id: "a", active: true }])).toBe("a");
    expect(onlyCashflowAccount([{ id: "a", active: false }])).toBe("a");
    expect(onlyCashflowAccount([{ id: "a", active: true }, { id: "b", active: false }])).toBe("a");
    expect(onlyCashflowAccount([{ id: "a", active: true }, { id: "b", active: true }])).toBe("");
    expect(onlyCashflowAccount([{ id: "a", active: false }, { id: "b", active: false }])).toBe("");
  });
});
