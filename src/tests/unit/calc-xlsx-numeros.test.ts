import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseCell, toXlsx } from "@/lib/calc/export";
import { TJSP_FACTORS } from "@/lib/calc/bundled-tables";
import { calcTjsp } from "@/lib/calc/tjsp";

describe("planilha do cálculo com números de verdade", () => {
  it("reconhece dinheiro, percentual, índice e data", () => {
    expect(parseCell("R$ 1.234,56")).toMatchObject({ value: 1234.56, money: true });
    expect(parseCell("-R$ 10,00")).toMatchObject({ value: -10 });
    expect(parseCell("R$ 80,00 — 8 meses (8,00%)")).toMatchObject({ value: 80, money: true });
    expect(parseCell("8,00%")).toMatchObject({ value: 0.08, format: "0.00%" });
    expect(parseCell("1,02345678")).toMatchObject({ value: 1.02345678 });
    expect(parseCell("01/01/2024")).toMatchObject({ value: 45292, format: "dd/mm/yyyy" });
    expect(parseCell("31/02/2024")).toBeNull();
    expect(parseCell("Duplicata 12")).toBeNull();
  });

  it("grava número e soma o total com fórmula", async () => {
    const r = calcTjsp(
      { metodo: "TABELA_TJSP", itens: [{ descricao: "A", valor: "1000.00", vencimento: "2024-01-10" }, { descricao: "B", valor: "500.00", vencimento: "2024-02-10" }], dataBase: "2024-08-01" },
      { tabela: new Map(Object.entries(TJSP_FACTORS)), selic: new Map() },
    );
    const zip = await JSZip.loadAsync(await toXlsx(r));
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain("<v>1000</v>");
    expect(sheet).toMatch(/<f>SUM\(H\d+:H\d+\)<\/f>/);
    expect(await zip.file("xl/styles.xml")!.async("string")).toContain("<numFmts");
  });
});
