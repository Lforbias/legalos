import { describe, expect, it } from "vitest";
import { overdueSummary, parsePercentBp, percentOf, reportUntil, type Parcel } from "@/lib/finance/settlement";

const p = (number: number, dueDate: string, amountCents: bigint, paidOn: string | null = null): Parcel => ({ number, dueDate, amountCents, paidOn });

describe("acordo vigiado: contas", () => {
  it("multa sobre a parcela atrasada ou sobre o saldo, em centavos exatos", () => {
    const parcels = [p(1, "2026-01-10", 33_334n, "2026-01-10"), p(2, "2026-02-10", 33_333n), p(3, "2026-03-10", 33_333n)];
    expect(overdueSummary(parcels, 5000, "PARCELA", "2026-02-11")).toMatchObject({ overdueCents: 33_333n, balanceCents: 66_666n, penaltyCents: 16_667n });
    expect(overdueSummary(parcels, 5000, "SALDO", "2026-02-11").penaltyCents).toBe(33_333n);
    // no dia do vencimento ainda não há atraso
    expect(overdueSummary(parcels, 5000, "PARCELA", "2026-02-10")).toMatchObject({ overdueCents: 0n, penaltyCents: 0n });
    expect(overdueSummary(parcels, null, "PARCELA", "2026-02-11").penaltyCents).toBe(0n);
  });
  it("percentual e prazo", () => {
    expect([parsePercentBp("50"), parsePercentBp("12,5 %"), parsePercentBp("0"), parsePercentBp("101"), parsePercentBp("abc")]).toEqual([5000, 1250, null, null, null]);
    expect(percentOf(1n, 5000)).toBe(1n);
    expect(reportUntil("2026-02-27", 5)).toBe("2026-03-04");
    expect(reportUntil("2026-02-27", null)).toBeNull();
  });
});
