import { describe, expect, it } from "vitest";
import { accumulateCashflow, cashflowPageSize, monthRange, paginateCashflowRows, signedCash } from "@/lib/finance/account-cashflow";

describe("fluxo de caixa da conta", () => {
  it("entrada soma e saída subtrai, em centavos", () => {
    expect(signedCash("RECEIVABLE", 15000n)).toBe(15000n);
    expect(signedCash("PAYABLE", 15000n)).toBe(-15000n);
  });

  it("acumula o projetado com todos os movimentos e o real só com o conciliado", () => {
    const rows = accumulateCashflow(100000n, 100000n, [
      { kind: "RECEIVABLE", projectedCents: 20000n, realCents: 0n },
      { kind: "PAYABLE", projectedCents: 8000n, realCents: 0n },
      { kind: "RECEIVABLE", projectedCents: 30000n, realCents: 0n },
      { kind: "RECEIVABLE", projectedCents: 10000n, realCents: 10000n },
    ]);
    expect(rows.map((r) => r.projectedAccumulated)).toEqual(["1200.00", "1120.00", "1420.00", "1520.00"]);
    expect(rows.map((r) => r.realAccumulated)).toEqual(["1000.00", "1000.00", "1000.00", "1100.00"]);
  });

  it("reconhece o intervalo do mês, inclusive dezembro", () => {
    expect(monthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(monthRange("2026-13")).toBeNull();
    expect(monthRange("dezembro")).toBeNull();
  });

  it("pagina a lista sem mudar o tamanho padrão quando o valor é inválido", () => {
    expect(cashflowPageSize("15")).toBe(15);
    expect(cashflowPageSize("7")).toBe(20);
    const rows = Array.from({ length: 23 }, (_, i) => i + 1);
    expect(paginateCashflowRows(rows, 2, 10)).toEqual({ items: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], total: 23, page: 2, pages: 3, pageSize: 10 });
    expect(paginateCashflowRows(rows, 99, 10).page).toBe(3);
  });
});
