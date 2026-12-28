import { describe, expect, it } from "vitest";
import { calculateDeadline, forensicHolidays } from "@/lib/deadlines/calculator";
import { deadlineSuggestion, guessTriage } from "@/lib/notices/triage-rules";

describe("prazo com feriados forenses", () => {
  it("pula Carnaval, Quinta-feira Santa e Corpus Christi", () => {
    const h = forensicHolidays(2027, null);
    expect(h.get("2027-02-08")).toMatch(/Carnaval/);
    expect(h.get("2027-02-09")).toMatch(/Carnaval/);
    expect(h.get("2027-03-25")).toMatch(/Quinta-feira Santa/);
    expect(h.get("2027-05-27")).toMatch(/Corpus Christi/);
  });
  it("Justiça do Trabalho/Federal ganha os dias da Lei 5.010 e o feriado estadual", () => {
    const h = forensicHolidays(2027, "TRT2");
    expect(h.get("2027-08-11")).toBeTruthy();
    expect(h.get("2027-12-08")).toBeTruthy();
    expect(h.get("2027-07-09")).toMatch(/SP/);
    expect(forensicHolidays(2027, "TJSP").get("2027-08-11")).toBeUndefined();
  });
  it("conta 5 dias úteis atravessando o Carnaval", () => {
    // publicação sexta 05/02/2027; seg/ter de Carnaval não contam
    const sem = calculateDeadline({ startDate: "2027-02-05", days: 5, countType: "BUSINESS" });
    const com = calculateDeadline({ startDate: "2027-02-05", days: 5, countType: "BUSINESS", forensic: true, court: "TJSP" });
    expect(sem.dueDate).toBe("2027-02-12");
    expect(com.dueDate).toBe("2027-02-16");
    expect(com.note).toMatch(/Carnaval/);
  });
  it("trabalho e juizado contam em dias úteis", () => {
    expect(guessTriage("Manifeste-se a parte no prazo de 5 dias.", { court: "TRT2" }).countType).toBe("BUSINESS");
    expect(guessTriage("Intime-se para manifestação no prazo de 10 dias.", { court: "Juizado Especial Cível" }).countType).toBe("BUSINESS");
    expect(guessTriage("prazo de 10 dias corridos", { court: "TRT2" }).countType).toBe("CALENDAR");
  });
  it("sugere tipo e dias para a tela da publicação", () => {
    const s = deadlineSuggestion("Fica a parte ré citada para apresentar contestação.", { court: "TJSP" });
    expect(s).toMatchObject({ days: 15, countType: "BUSINESS", kind: "Contestação" });
  });
});

describe("sugestão de ato em decisão de recurso", () => {
  it("não sugere contestação quando a publicação é um acórdão que a menciona", () => {
    const s = deadlineSuggestion("ACÓRDÃO. Apelação cível. A ré apresentou contestação. Negaram provimento ao recurso.", { court: "TRF3" });
    expect(s.kind).not.toBe("Contestação");
  });
  it("continua sugerindo contestação na citação", () => {
    expect(deadlineSuggestion("Fica a parte ré citada para apresentar contestação.", { court: "TJSP" }).kind).toBe("Contestação");
  });
});
