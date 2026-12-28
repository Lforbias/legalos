import { describe, expect, it } from "vitest";
import { barcodeFromLine, barcodeSvg, dueFactor, formatLine, isValidBarcode, isValidLine, itfWidths, lineFromBarcode, mod10, mod11Barcode } from "@/lib/boleto/febraban";

/** Monta um código de barras Itaú válido (341, carteira 109) para os testes. */
function itauBarcode(factor: string, cents: number, free25: string) {
  const v = String(cents).padStart(10, "0");
  const no = `3419${factor}${v}${free25}`;
  return `${no.slice(0, 4)}${mod11Barcode(no)}${no.slice(4)}`;
}

describe("boleto Febraban", () => {
  it("módulo 10 e 11 com os exemplos clássicos", () => {
    expect(mod10("001905009")).toBe(5);
    expect(mod10("4014481606")).toBe(9);
    expect(mod11Barcode("0019373700000001000500940144816060680935031")).toBe(3);
  });

  it("linha digitável e código de barras vão e voltam sem perder nada", () => {
    const code = itauBarcode(dueFactor("2026-12-20"), 1_250_00, "1090000012300123456789000");
    expect(code).toHaveLength(44);
    expect(isValidBarcode(code)).toBe(true);
    const line = lineFromBarcode(code);
    expect(line).toHaveLength(47);
    expect(isValidLine(line)).toBe(true);
    expect(barcodeFromLine(line)).toBe(code);
    expect(line.slice(37)).toBe("0000125000");
    expect(formatLine(line)).toMatch(/^\d{5}\.\d{5} \d{5}\.\d{6} \d{5}\.\d{6} \d \d{14}$/);
  });

  it("recusa linha com dígito trocado", () => {
    const line = lineFromBarcode(itauBarcode("1234", 100, "1090000000100000000000000"));
    const bad = `${line.slice(0, 12)}${(Number(line[12]) + 1) % 10}${line.slice(13)}`;
    expect(isValidLine(bad)).toBe(false);
    expect(isValidLine("123")).toBe(false);
  });

  it("fator de vencimento recomeça em 1000 em 22/02/2025", () => {
    expect(dueFactor("2025-02-21")).toBe("9999");
    expect(dueFactor("2025-02-22")).toBe("1000");
    expect(dueFactor("2000-07-03")).toBe("1000");
  });

  it("barras Intercalado 2 de 5: início, 5 barras + 5 espaços por par e fim", () => {
    const w = itfWidths("12");
    expect(w.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(w.slice(-3)).toEqual([3, 1, 1]);
    expect(w).toHaveLength(4 + 10 + 3);
    expect(itfWidths("0".repeat(44))).toHaveLength(4 + 22 * 10 + 3);
    expect(() => itfWidths("123")).toThrow();
    expect(barcodeSvg("12")).toContain("<rect");
  });
});
