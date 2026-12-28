import JSZip from "jszip";
import type { CalcResult } from "./num";

const csvCell = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** CSV com ponto e vírgula e BOM (abre direto no Excel em português). */
export function toCsv(r: CalcResult): string {
  const out: string[] = [csvCell(r.title), ""];
  for (const s of r.sections) {
    out.push(csvCell(s.title), s.columns.map(csvCell).join(";"), ...s.rows.map((x) => x.map(csvCell).join(";")), "");
  }
  out.push("RESUMO", ...r.summary.map(([k, v]) => `${csvCell(k)};${csvCell(v)}`));
  if (r.warnings.length) out.push("", "AVISOS", ...r.warnings.map(csvCell));
  return "﻿" + out.join("\r\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const colName = (n: number) => String.fromCharCode(65 + n);

type XCell = { xml: (ref: string, style: number) => string; cents?: number };

const textCell = (v: string): XCell => ({ xml: (ref, style) => `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(v)}</t></is></c>` });

/**
 * Converte o texto formatado do resultado em número/data de verdade, com o formato de célula correspondente, para a planilha
 * somar e conferir. "R$ 80,00 — 8 meses (8,00%)" vira o número 80 e o detalhe fica no formato. O que não for reconhecido segue texto.
 */
export function parseCell(v: string): { value: number; format: string; money?: boolean } | null {
  const br = (n: string) => Number(n.replace(/\./g, "").replace(",", "."));
  const money = /^(-)?R\$ (\d{1,3}(?:\.\d{3})*,\d{2})( — [^"]+)?$/.exec(v);
  if (money) {
    const base = `"R$ "#,##0.00${money[3] ? `"${money[3]}"` : ""}`;
    return { value: (money[1] ? -1 : 1) * br(money[2]!), format: `${base};-${base}`, money: true };
  }
  const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  const month = date ? null : /^(0[1-9]|1[0-2])\/(\d{4})$/.exec(v);
  if (date || month) {
    const [d, m, y] = date ? [Number(date[1]), Number(date[2]), Number(date[3])] : [1, Number(month![1]), Number(month![2])];
    const at = new Date(Date.UTC(y, m - 1, d));
    if (y < 1901 || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
    return { value: (at.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000, format: date ? "dd/mm/yyyy" : "mm/yyyy" };
  }
  const pct = /^(-?\d+(?:,(\d+))?)%$/.exec(v);
  if (pct) return { value: Number((br(pct[1]!) / 100).toFixed(12)), format: `0${pct[2] ? `.${"0".repeat(pct[2].length)}` : ""}%` };
  const dec = /^-?\d+,(\d+)$/.exec(v);
  if (dec) return { value: br(v), format: `0.${"0".repeat(dec[1]!.length)}` };
  return null;
}

/** Planilha .xlsx mínima no padrão do escritório (cabeçalho bordô, linhas alternadas, total em destaque). */
export async function toXlsx(r: CalcResult): Promise<Buffer> {
  const rows: { cells: (string | XCell)[]; style: number }[] = [{ cells: [r.title], style: 4 }, { cells: [], style: 0 }];
  // um estilo por combinação (linha comum, alternada ou total) + formato numérico; os 5 primeiros são os fixos
  const formats: string[] = [];
  const xfs: { fmt: number; style: number }[] = [];
  const styleFor = (format: string, style: number) => {
    let fmt = formats.indexOf(format);
    if (fmt < 0) fmt = formats.push(format) - 1;
    let i = xfs.findIndex((x) => x.fmt === fmt && x.style === style);
    if (i < 0) i = xfs.push({ fmt, style }) - 1;
    return 5 + i;
  };
  const cell = (v: string, formula?: string): XCell => {
    const p = parseCell(v);
    if (!p) return textCell(v);
    return { cents: p.money ? Math.round(p.value * 100) : undefined, xml: (ref, style) => `<c r="${ref}" s="${styleFor(p.format, style)}">${formula ? `<f>${formula}</f>` : ""}<v>${p.value}</v></c>` };
  };
  // colunas de dinheiro dos itens, para o total do resumo ser uma fórmula SOMA conferível
  const moneyColumns: { range: string; cents: number }[] = [];
  for (const s of r.sections) {
    rows.push({ cells: [s.title], style: 4 }, { cells: s.columns, style: 1 });
    const first = rows.length + 1;
    const cells = s.rows.map((x) => x.map((v) => cell(v)));
    cells.forEach((x, i) => rows.push({ cells: x, style: i % 2 ? 2 : 0 }));
    s.columns.forEach((_, c) => {
      const values = cells.map((x) => x[c]?.cents);
      if (values.length && values.every((v) => v !== undefined)) moneyColumns.push({ range: `${colName(c)}${first}:${colName(c)}${rows.length}`, cents: values.reduce<number>((a, v) => a + v!, 0) });
    });
    rows.push({ cells: [], style: 0 });
  }
  rows.push({ cells: ["RESUMO"], style: 4 });
  r.summary.forEach(([k, v]) => {
    const total = /^TOTAL|atualizado/i.test(k) ? parseCell(v) : null;
    // só usa fórmula quando a soma da coluna dá exatamente o valor (honorários, multa e deduções ficam como número)
    const column = total?.money ? moneyColumns.findLast((c) => c.cents === Math.round(total.value * 100)) : undefined;
    rows.push({ cells: [k, cell(v, column ? `SUM(${column.range})` : undefined)], style: /^TOTAL|VENCIMENTO/.test(k) ? 3 : 0 });
  });
  if (r.warnings.length) { rows.push({ cells: [], style: 0 }, { cells: ["AVISOS"], style: 4 }); r.warnings.forEach((w) => rows.push({ cells: [w], style: 0 })); }
  const maxCols = Math.max(...rows.map((x) => x.cells.length), 1);
  const sheetRows = rows.map((row, ri) => `<row r="${ri + 1}">${row.cells.map((c, ci) => (typeof c === "string" ? textCell(c) : c).xml(`${colName(ci)}${ri + 1}`, row.style)).join("")}</row>`).join("");
  const cols = `<cols>${Array.from({ length: maxCols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 0 ? 34 : 18}" customWidth="1"/>`).join("")}</cols>`;
  // linha alternada e total repetem fonte e fundo dos estilos fixos 2 e 3
  const base: Record<number, string> = { 2: 'fontId="0" fillId="3" applyFill="1"', 3: 'fontId="2" fillId="4" applyFont="1" applyFill="1"' };
  const extraXfs = xfs.map((x) => `<xf numFmtId="${164 + x.fmt}" applyNumberFormat="1" ${base[x.style] ?? 'fontId="0" fillId="0"'}/>`).join("");
  const numFmts = formats.length ? `<numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(f).replace(/"/g, "&quot;")}"/>`).join("")}</numFmts>` : "";
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmts}<fonts count="3"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="9"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF630F16"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFAF3EE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF4A0B11"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${5 + xfs.length}"><xf fontId="0" fillId="0"/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf fontId="0" fillId="3" applyFill="1"/><xf fontId="2" fillId="4" applyFont="1" applyFill="1"/><xf fontId="0" fillId="0"><alignment/></xf>${extraXfs}</cellXfs></styleSheet>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Cálculo" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", styles);
  zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${sheetRows}</sheetData></worksheet>`);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
