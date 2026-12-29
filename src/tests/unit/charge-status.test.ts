import { describe, expect, it } from "vitest";
import { chargeBadgeLabel, chargeFilter, needsChargeSignal } from "@/lib/finance/charge-status";
import { cashflowChargeFilter, filterCashflowRows } from "@/lib/finance/cashflow-filters";

describe("situação da cobrança do recebimento", () => {
  it("reconhece o filtro e o selo", () => {
    expect(chargeFilter("sem")).toBe("sem");
    expect(chargeFilter("gerada")).toBe("gerada");
    expect(chargeFilter("xyz")).toBe("todas");
    expect(cashflowChargeFilter("")).toBe("todas");
    expect(chargeBadgeLabel(false)).toBe("Sem cobrança");
    expect(chargeBadgeLabel(true)).toBe("Cobrança gerada");
    expect(chargeBadgeLabel(false, true)).toBe("Pix vencido");
    expect(chargeBadgeLabel(true, true)).toBe("Cobrança gerada");
    expect(needsChargeSignal("RECEIVABLE", "OPEN")).toBe(true);
    expect(needsChargeSignal("RECEIVABLE", "PAID")).toBe(false);
    expect(needsChargeSignal("PAYABLE", "OPEN")).toBe(false);
  });

  it("no fluxo de caixa, cobrança gerada inclui o recebimento já baixado", () => {
    const today = "2026-11-20";
    const rows = [
      { id: "1", status: "OPEN", dueDate: "2026-11-25", reconciled: false, kind: "RECEIVABLE" as const, clientId: "c1", counterparty: null, chargeGenerated: false },
      { id: "2", status: "OPEN", dueDate: "2026-11-10", reconciled: false, kind: "PAYABLE" as const, clientId: null, counterparty: "Imobiliária", chargeGenerated: false },
      { id: "3", status: "PARTIAL", dueDate: "2026-11-12", reconciled: false, kind: "RECEIVABLE" as const, clientId: "c2", counterparty: null, chargeGenerated: true },
      { id: "4", status: "PAID", dueDate: "2026-11-15", reconciled: true, kind: "RECEIVABLE" as const, clientId: "c1", counterparty: null, chargeGenerated: true },
      { id: "5", status: "PAID", dueDate: "2026-11-16", reconciled: false, kind: "RECEIVABLE" as const, clientId: "c1", counterparty: null, chargeGenerated: false },
    ];
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "sem" }, today).map((r) => r.id)).toEqual(["1"]);
    expect(filterCashflowRows(rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "gerada" }, today).map((r) => r.id)).toEqual(["3", "4"]);
  });
});
