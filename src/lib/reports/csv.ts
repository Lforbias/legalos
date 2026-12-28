export type CsvCell = string | number | null | undefined;

/** Texto que o Excel/Calc executaria como fórmula (injeção de CSV) ganha um apóstrofo na frente. */
function safeText(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Colunas de dinheiro saem sempre com duas casas ("2400,00"). */
export const isMoneyHeader = (h: string) => /^(valor|pago|saldo|total|receita|despesa|d[ée]bitos?|cr[ée]ditos?)(?![a-zà-ú])/i.test(h);

/** "2026-12-24" → "24/12/2026": é como o Excel em português reconhece a data. */
const brDate = (s: string) => s.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1");

function cell(v: CsvCell, money = false): string {
  if (v === null || v === undefined) return '""';
  const text = typeof v === "number" ? (Number.isFinite(v) ? (money ? v.toFixed(2) : String(v)).replace(".", ",") : "") : safeText(brDate(v));
  return `"${text.replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
}

/** CSV para Excel em português: separador `;`, vírgula decimal, UTF-8 com BOM. Números entram como número (negativos válidos); texto é neutralizado. */
export function toCsv(headers: string[], rows: CsvCell[][]): string {
  const lines = [headers.map((h) => cell(h)).join(";"), ...rows.map((r) => r.map((v, i) => cell(v, isMoneyHeader(headers[i] ?? ""))).join(";"))];
  return `﻿${lines.join("\r\n")}\r\n`;
}
