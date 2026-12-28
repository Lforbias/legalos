import { describe, expect, it } from "vitest";
import { collectionMessage, estimateTaxes, findDuplicates, matchesPattern, openCashEvents, patternOf, projectCash, suggestFor } from "@/lib/finance/bpo";
import { centsOf, expenseCodeForCategory, naturalBalance, revenueCodeFor } from "@/lib/finance/chart";

describe("padrão do extrato", () => {
  it("tira palavras de banco, números e datas e fica com o nome", () => {
    expect(patternOf("PIX ENVIADO JOAO SILVA 12/03")).toBe("joao silva");
    expect(patternOf("TED 12345 ALUGUEL IMOBILIARIA CENTRAL LTDA")).toBe("aluguel imobiliaria central");
    expect(patternOf("PIX 123")).toBe("");
  });
  it("reconhece o padrão no texto, ignorando acento e caixa", () => {
    expect(matchesPattern("Pagamento ALUGUEL - Imobiliária Central", "aluguel imobiliaria")).toBe(true);
    expect(matchesPattern("Mensalidade software", "aluguel")).toBe(false);
  });
});

describe("sugestão de classificação", () => {
  const cats = [{ id: "c1", name: "Aluguel" }, { id: "c2", name: "Software e sistemas" }];
  it("regra aprendida vence o histórico, e a confiança cresce com o uso", () => {
    const rules = [{ pattern: "imobiliaria central", categoryId: "c1", costCenterId: null, clientId: null, hits: 3, source: "LEARNED" }];
    const s = suggestFor("TED IMOBILIARIA CENTRAL", rules, [], cats);
    expect(s).toMatchObject({ categoryId: "c1", source: "RULE", confidence: 86 });
    expect(suggestFor("TED IMOBILIARIA CENTRAL", [{ ...rules[0]!, source: "MANUAL" }], [], cats).confidence).toBe(95);
  });
  it("histórico parecido sugere com confiança moderada (nunca passa de 85)", () => {
    const hist = [1, 2, 3, 4, 5].map(() => ({ text: "Google Workspace", categoryId: "c2", costCenterId: null, clientId: null }));
    const s = suggestFor("GOOGLE WORKSPACE MENSAL", [], hist, cats);
    expect(s.source).toBe("HISTORY");
    expect(s.confidence).toBeLessThanOrEqual(85);
    expect(s.categoryId).toBe("c2");
  });
  it("sem nada, não chuta", () => {
    expect(suggestFor("XYZ QWE", [], [], cats)).toMatchObject({ categoryId: null, confidence: 0, source: "NONE" });
  });
});

describe("caixa", () => {
  it("acha o primeiro dia negativo e o ponto mais baixo", () => {
    const p = projectCash(100_000n, [{ date: "2027-01-05", cents: -80_000n }, { date: "2027-01-10", cents: -50_000n }, { date: "2027-01-20", cents: 200_000n }]);
    expect(p.firstNegative).toBe("2027-01-10");
    expect(p.minBalance).toBe(-30_000n);
    expect(p.endBalance).toBe(170_000n);
    expect(projectCash(10n, []).firstNegative).toBeNull();
  });
});

describe("duplicidade", () => {
  it("mesmo valor, mesma contraparte e datas próximas = suspeito o mais novo", () => {
    const l = [
      { id: "a", counterparty: "Imobiliária Central", description: "Aluguel", cents: 500_000n, date: "2027-01-05" },
      { id: "b", counterparty: "IMOBILIARIA CENTRAL", description: "Aluguel jan", cents: 500_000n, date: "2027-01-07" },
      { id: "c", counterparty: "Imobiliária Central", description: "Aluguel", cents: 500_000n, date: "2027-02-05" },
    ];
    const d = findDuplicates(l);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ keep: { id: "a" }, suspect: { id: "b" } });
  });
});

describe("texto de cobrança", () => {
  const base = { clientName: "Maria Souza", description: "Honorários de março", amount: "1500.00", dueDate: "2027-03-10", officeName: "Escritório X" };
  it("muda o tom conforme o atraso", () => {
    expect(collectionMessage({ ...base, daysLate: 5 }).tone).toBe("amigavel");
    expect(collectionMessage({ ...base, daysLate: 30 }).tone).toBe("firme");
    const f = collectionMessage({ ...base, daysLate: 80 });
    expect(f.tone).toBe("final");
    expect(f.text).toContain("10/03/2027");
    expect(f.text).toContain("Maria");
  });
});

describe("estimativa de impostos", () => {
  it("Simples Anexo IV: alíquota efetiva da faixa 2", () => {
    // RBT12 = 300 mil, receita do mês = 30 mil: (300000*9% - 8100)/300000 = 6,3% → 1.890,00
    const t = estimateTaxes({ regime: "SIMPLES_IV", monthRevenue: 3_000_000n, rbt12: 30_000_000n });
    expect(t.total).toBe(189_000n);
    expect(t.effectiveBp).toBe(630);
  });
  it("Simples sem histórico usa a receita do mês × 12; sem receita não há DAS; acima do teto avisa", () => {
    expect(estimateTaxes({ regime: "SIMPLES_IV", monthRevenue: 1_000_000n, rbt12: 0n }).total).toBe(45_000n); // 4,5%
    expect(estimateTaxes({ regime: "SIMPLES_IV", monthRevenue: 0n, rbt12: 0n }).total).toBe(0n);
    expect(estimateTaxes({ regime: "SIMPLES_IV", monthRevenue: 100n, rbt12: 600_000_000n }).notes[0]).toContain("limite");
  });
  it("Lucro presumido: soma IRPJ, adicional, CSLL, PIS, COFINS e ISS", () => {
    const t = estimateTaxes({ regime: "PRESUMIDO", monthRevenue: 10_000_000n, issBp: 300 }); // R$ 100 mil
    expect(t.lines.find((l) => l.name.startsWith("IRPJ"))?.amount).toBe(480_000n); // 32% = 32.000 × 15% = 4.800
    expect(t.lines.find((l) => l.name.startsWith("Adicional"))?.amount).toBe(120_000n); // (32.000 − 20.000) × 10%
    expect(t.lines.find((l) => l.name.startsWith("CSLL"))?.amount).toBe(288_000n);
    expect(t.lines.find((l) => l.name.startsWith("PIS"))?.amount).toBe(65_000n);
    expect(t.lines.find((l) => l.name.startsWith("COFINS"))?.amount).toBe(300_000n);
    expect(t.lines.find((l) => l.name.startsWith("ISS"))?.amount).toBe(300_000n);
    expect(t.total).toBe(480_000n + 120_000n + 288_000n + 65_000n + 300_000n + 300_000n);
  });
});

describe("plano de contas", () => {
  it("sugere a conta pela categoria", () => {
    expect(expenseCodeForCategory("Aluguel do escritório")).toBe("5.1.3");
    expect(expenseCodeForCategory("Pró-labore sócios")).toBe("5.1.2");
    expect(expenseCodeForCategory("Custas processuais")).toBe("5.1.6");
    expect(expenseCodeForCategory("Mensalidade software")).toBe("5.1.4");
    expect(expenseCodeForCategory("Qualquer coisa")).toBe("5.1.99");
    expect(revenueCodeFor("Honorários de êxito", "FEE")).toBe("4.1.2");
    expect(revenueCodeFor(null, "FEE")).toBe("4.1.1");
    expect(revenueCodeFor("Rendimentos", "OTHER")).toBe("4.1.9");
  });
  it("natureza do saldo e conversão de centavos", () => {
    expect(naturalBalance("ASSET", 1000n, 300n)).toBe(700n);
    expect(naturalBalance("REVENUE", 300n, 1000n)).toBe(700n);
    expect(centsOf("1234.5")).toBe(123450n);
    expect(centsOf("-10.05")).toBe(-1005n);
    expect(centsOf(null)).toBe(0n);
  });
});

describe("caixa projetado: o que entra na conta", () => {
  it("atrasado a receber fica de fora e é informado; atrasado a pagar sai hoje", () => {
    const r = openCashEvents([
      { payable: false, due: "2027-01-01", cents: 711_667n },
      { payable: false, due: "2027-01-20", cents: 100_000n },
      { payable: true, due: "2027-01-02", cents: 30_000n },
    ], "2027-01-10");
    expect(r).toMatchObject({ toReceive: 100_000n, toPay: 30_000n, overdueLeftOut: 711_667n });
    expect(projectCash(50_000n, r.events).endBalance).toBe(120_000n);
    expect(r.events).toContainEqual({ date: "2027-01-10", cents: -30_000n });
  });
});
