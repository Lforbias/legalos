import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { toCsv } from "@/lib/reports/csv";
import { toXlsx } from "@/lib/reports/xlsx";

describe("CSV de relatórios", () => {
  it("usa BOM, separador ; e CRLF; números com vírgula decimal e negativos intactos", () => {
    const out = toCsv(["A", "B"], [["x", -12.5], ["y", 3]]);
    expect(out.startsWith("﻿")).toBe(true);
    expect(out).toContain('"A";"B"\r\n');
    expect(out).toContain('"x";"-12,5"');
    expect(out).toContain('"y";"3"');
  });
  it("neutraliza texto que viraria fórmula no Excel e escapa aspas e quebras de linha", () => {
    const out = toCsv(["T"], [["=1+1"], ["+cmd"], ["-x"], ["@SOMA(A1)"], ['diz "oi"\nlinha'], [null], [Number.NaN]]);
    expect(out).toContain(`"'=1+1"`);
    expect(out).toContain(`"'+cmd"`);
    expect(out).toContain(`"'-x"`);
    expect(out).toContain(`"'@SOMA(A1)"`);
    expect(out).toContain('"diz ""oi"" linha"');
    expect(out.split("\r\n").filter(Boolean)).toHaveLength(8);
  });
});

describe("datas e dinheiro nas planilhas", () => {
  it("CSV usa dd/mm/aaaa e duas casas nas colunas de valor", () => {
    const out = toCsv(["Data", "Valor", "Tarefas"], [["2026-12-24", 2400, 3]]);
    expect(out).toContain('"24/12/2026";"2400,00";"3"');
  });
  it("Excel grava data como célula de data", async () => {
    const zip = await JSZip.loadAsync(await toXlsx("T", ["Data", "Outra", "CNJ"], [["2026-12-24", "24/12/2026", "2026-13-40"]]));
    const sheet = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
    expect(sheet).toContain('<c r="A2" s="2"><v>46380</v></c>');
    expect(sheet).toContain('<c r="B2" s="2"><v>46380</v></c>');
    expect(sheet).toContain("2026-13-40");
  });
});
