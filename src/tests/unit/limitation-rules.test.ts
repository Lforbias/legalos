import { describe, expect, it } from "vitest";
import { alertMark, countdownText, suggestDeadline } from "@/modules/limitation/rules";

describe("relógio da prescrição (regras)", () => {
  it("só sugere para a saída do emprego, na data mais cedo", () => {
    expect(suggestDeadline("TERMINATION", "2025-01-10")).toBe("2027-01-10");
    expect(suggestDeadline("TERMINATION", "2024-02-29")).toBe("2026-02-28");
    expect(suggestDeadline("OTHER", "2025-01-10")).toBeNull();
  });
  it("conta os dias, diz quando falta confirmar e marca os avisos", () => {
    expect(countdownText("2027-01-10", false, "2026-12-27")).toBe("Faltam 14 dias para ajuizar (a confirmar)");
    expect(countdownText("2027-01-10", true, "2027-01-11")).toContain("passou");
    expect(countdownText(null, false, "2027-01-11")).toContain("ainda não definida");
    expect([91, 90, 61, 60, 31, 30, 8, 7, 0, -1].map((n) => alertMark(new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10), "2027-01-01")))
      .toEqual([null, "90", "90", "60", "60", "30", "30", "7", "7", "overdue"]);
  });
});
