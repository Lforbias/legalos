import { describe, expect, it } from "vitest";
import { dateInText, maskSecrets, ruleException, safeSuggestion } from "@/server/services/daily-manager.rules";

describe("regras do gestor diário", () => {
  it("lê a data da perícia na conversa, inclusive virando o ano", () => {
    expect(dateInText("a perícia é amanhã", "2026-12-29")?.date).toBe("2026-12-30");
    expect(dateInText("audiência dia 05", "2026-12-29")?.date).toBe("2027-01-05");
    expect(dateInText("perícia 04/01", "2026-12-29")?.date).toBe("2027-01-04");
    expect(ruleException("2026-12-29", "OFFICE", { date: "2027-02-20", label: "Perícia" }, [])).toBeNull();
    expect(dateInText("pago amanhã", "2026-12-29")).toBeNull();
  });
  it("sobe a urgência, barra parecer e retorno depois da data, e oculta segredo", () => {
    const critical = { date: "2026-12-31", label: "Perícia" };
    expect(ruleException("2026-12-29", "OFFICE", critical, [])).toContain("quinta-feira");
    expect(ruleException("2026-12-29", "NONE", critical, [])).toBeNull();
    expect(safeSuggestion("Retornamos após o recesso.", "MARIA", "2026-12-29", critical).text).toContain("Olá, Maria!");
    expect(safeSuggestion("Vou verificar e retorno.", "MARIA", "2026-12-29", critical).note).toBeNull();
    expect(maskSecrets("senha: abc123, agência 1234 conta 99887-6")).not.toMatch(/abc123|1234|99887/);
  });
});
