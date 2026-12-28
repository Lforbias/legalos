import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { moneyInWords } from "@/lib/format/extenso";
import { renderLetterPdf } from "@/lib/reports/letter-pdf";

describe("valor por extenso", () => {
  it.each([
    ["0.01", "um centavo"],
    ["1.00", "um real"],
    ["100.00", "cem reais"],
    ["101.50", "cento e um reais e cinquenta centavos"],
    ["1490.00", "mil quatrocentos e noventa reais"],
    ["1500.00", "mil e quinhentos reais"],
    ["2000.00", "dois mil reais"],
    ["31200.00", "trinta e um mil e duzentos reais"],
    ["1000000.00", "um milhão de reais"],
    ["2500000.25", "dois milhões e quinhentos mil reais e vinte e cinco centavos"],
  ])("%s", (value, words) => expect(moneyInWords(value)).toBe(words));
});

describe("PDF com timbre", () => {
  it("gera páginas com parágrafos e tabela longa, sem quebrar em caractere sem desenho", async () => {
    const bytes = await renderLetterPdf({
      title: "Memória de cálculo", officeName: "Escritório Teste", letterhead: null,
      blocks: [{ text: "Com emoji 🙂" }, { columns: ["Mês", "Valor"], rows: Array.from({ length: 120 }, (_, i) => [`m${i}`, "R$ 1.234,56"]) }, { signature: "Responsável" }],
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
  });
});
