/**
 * Boleto bancário (padrão Febraban): código de barras de 44 dígitos ↔ linha digitável de 47, dígitos verificadores
 * e o desenho das barras (Intercalado 2 de 5). Sem dependências; não fala com banco nenhum.
 *
 * Código de barras: banco(3) moeda(1) DV(1) fator de vencimento(4) valor(10) campo livre(25).
 * Linha digitável: [banco moeda livre1-5 DV] [livre6-15 DV] [livre16-25 DV] [DV geral] [fator valor].
 */

const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** Módulo 10 (campos da linha digitável). */
export function mod10(num: string): number {
  let sum = 0;
  let w = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    const p = Number(num[i]) * w;
    sum += p > 9 ? Math.floor(p / 10) + (p % 10) : p;
    w = w === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

/** Módulo 11 do DV geral do código de barras (pesos 2 a 9; resultado 0, 10 ou 11 vira 1). */
export function mod11Barcode(num43: string): number {
  let sum = 0;
  let w = 2;
  for (let i = num43.length - 1; i >= 0; i--) {
    sum += Number(num43[i]) * w;
    w = w === 9 ? 2 : w + 1;
  }
  const dv = 11 - (sum % 11);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

export function isValidBarcode(code: string): boolean {
  const c = digitsOnly(code);
  if (c.length !== 44) return false;
  return mod11Barcode(c.slice(0, 4) + c.slice(5)) === Number(c[4]);
}

export function lineFromBarcode(code: string): string {
  const c = digitsOnly(code);
  if (c.length !== 44) throw new Error("Código de barras precisa ter 44 dígitos.");
  const free = c.slice(19);
  const f1 = c.slice(0, 4) + free.slice(0, 5);
  const f2 = free.slice(5, 15);
  const f3 = free.slice(15, 25);
  return `${f1}${mod10(f1)}${f2}${mod10(f2)}${f3}${mod10(f3)}${c[4]}${c.slice(5, 19)}`;
}

export function barcodeFromLine(line: string): string {
  const l = digitsOnly(line);
  if (l.length !== 47) throw new Error("Linha digitável precisa ter 47 dígitos.");
  return l.slice(0, 4) + l[32] + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
}

/** Linha digitável confere: os três DVs de campo (módulo 10) e o DV geral do código de barras. */
export function isValidLine(line: string): boolean {
  const l = digitsOnly(line);
  if (l.length !== 47) return false;
  const ok = (a: number, b: number) => mod10(l.slice(a, b)) === Number(l[b]);
  return ok(0, 9) && ok(10, 20) && ok(21, 31) && isValidBarcode(barcodeFromLine(l));
}

/** 00190.00009 01234.567893 12345.678906 1 23450000010000 */
export function formatLine(line: string): string {
  const l = digitsOnly(line);
  if (l.length !== 47) return line;
  return `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}`;
}

// ---------------- Intercalado 2 de 5 ----------------
const ITF: Record<string, string> = { "0": "nnwwn", "1": "wnnnw", "2": "nwnnw", "3": "wwnnn", "4": "nnwnw", "5": "wnwnn", "6": "nwwnn", "7": "nnnww", "8": "wnnwn", "9": "nwnwn" };

/** Larguras alternadas barra/espaço (começa por barra), em módulos: estreito = 1, largo = 3. */
export function itfWidths(code: string): number[] {
  const c = digitsOnly(code);
  if (c.length === 0 || c.length % 2 !== 0) throw new Error("O Intercalado 2 de 5 precisa de quantidade par de dígitos.");
  const W = (x: string) => (x === "w" ? 3 : 1);
  const out = [1, 1, 1, 1]; // início: barra, espaço, barra, espaço estreitos
  for (let i = 0; i < c.length; i += 2) {
    const bars = ITF[c[i]!]!;
    const spaces = ITF[c[i + 1]!]!;
    for (let k = 0; k < 5; k++) out.push(W(bars[k]!), W(spaces[k]!));
  }
  out.push(3, 1, 1); // fim: barra larga, espaço, barra
  return out;
}

/** SVG das barras do boleto (só retângulos pretos; altura fixa de 13 mm no padrão, aqui em unidades do viewBox). */
export function barcodeSvg(code: string, opts: { module?: number; height?: number } = {}): string {
  const m = opts.module ?? 1;
  const h = opts.height ?? 50;
  const widths = itfWidths(code);
  let x = 0;
  const rects: string[] = [];
  widths.forEach((w, i) => {
    if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${w * m}" height="${h}"/>`);
    x += w * m;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x} ${h}" preserveAspectRatio="none" role="img" aria-label="Código de barras do boleto" fill="#000">${rects.join("")}</svg>`;
}

/** Fator de vencimento (dias desde 07/10/1997; a partir de 22/02/2025 recomeça em 1000). */
export function dueFactor(ymd: string): string {
  const [y, mo, d] = ymd.split("-").map(Number);
  const days = Math.round((Date.UTC(y!, mo! - 1, d!) - Date.UTC(1997, 9, 7)) / 86_400_000);
  const f = days >= 10_000 ? ((days - 10_000) % 9_000) + 1_000 : days;
  return String(f).padStart(4, "0");
}
