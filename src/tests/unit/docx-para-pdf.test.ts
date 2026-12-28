import { describe, expect, it } from "vitest";
import { textToDocx } from "@/lib/templates/docx";
import { readGeneratedDocx } from "@/lib/templates/docx-read";
import { renderPreviewPdf, UnsupportedPdfText } from "@/lib/templates/pdf";

describe("Word gerado de modelo → PDF para assinar", () => {
  const text = "# CONTRATO & HONORÁRIOS\n\nCláusula <1>: \"João\".\nLinha dois.\n\nSão Paulo.";

  it("lê de volta o texto e o timbrado", async () => {
    const buf = await textToDocx(text, "Contrato", { headerText: "Escritório X", footerText: "Rua Y", logo: null, logoMime: null, showPageNumbers: true });
    const read = await readGeneratedDocx(buf);
    expect(read.text).toBe(text);
    expect(read.letterhead).toMatchObject({ headerText: "Escritório X", footerText: "Rua Y", showPageNumbers: true, logo: null });
  });

  it("o PDF final recusa caractere que sairia como '?'", async () => {
    await expect(renderPreviewPdf("Valor 中", "t", null, { final: true, strict: true })).rejects.toBeInstanceOf(UnsupportedPdfText);
    const pdf = await renderPreviewPdf(text, "t", null, { final: true, strict: true });
    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
  });
});
