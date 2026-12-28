import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { imageSize, type LetterheadData } from "@/lib/templates/letterhead";

/**
 * Documento em PDF (A4 em pé) com o timbrado do escritório, parágrafos e tabelas alinhadas: memória de cálculo,
 * recibo e extrato do cliente. Sem timbrado cadastrado, o topo leva o nome do escritório. Função sem I/O.
 */
export type PdfBlock =
  | { heading: string }
  | { text: string; bold?: boolean; size?: number; center?: boolean }
  | { columns: string[]; rows: string[][] }
  | { signature: string };

const W = 595.28, H = 841.89, MX = 50, TOP = 48, BOTTOM = 48;
const NUMERIC = /^-?\s*(R\$\s*)?-?[\d.]*\d(,\d+)?\s*%?$/;

function safe(font: PDFFont, text: string): string {
  const set = new Set(font.getCharacterSet());
  let out = "";
  for (const ch of String(text).normalize("NFC").replace(/−/g, "-").replace(/\s+/g, " ")) out += set.has(ch.codePointAt(0)!) ? ch : "?";
  return out;
}

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (let word of safe(font, text).split(" ")) {
    while (font.widthOfTextAtSize(word, size) > width && word.length > 1) {
      let n = word.length - 1;
      while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
      if (line) out.push(line);
      line = "";
      out.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word; } else line = next;
  }
  out.push(line);
  return out;
}

export async function renderLetterPdf(input: { title: string; officeName: string; letterhead: LetterheadData | null; blocks: PdfBlock[] }): Promise<Uint8Array> {
  const { letterhead: lh } = input;
  const pdf = await PDFDocument.create();
  pdf.setTitle(input.title.slice(0, 120));
  pdf.setCreator("LegalOS");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (lh?.logo && lh.logoMime) logo = lh.logoMime === "image/png" ? await pdf.embedPng(lh.logo) : await pdf.embedJpg(lh.logo);
  const lines = (s: string | null | undefined) => (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const head = lines(lh?.headerText);
  if (!head.length && !logo) head.push(input.officeName);
  const foot = lines(lh?.footerText);
  const logoH = logo ? 44 : 0;
  const width = W - MX * 2;
  const top = H - TOP - logoH - head.length * 12 - 20;
  const bottom = BOTTOM + foot.length * 11 + 22;

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([W, H]); pages.push(page); y = top; };
  newPage();
  const ensure = (h: number) => { if (y - h < bottom) newPage(); };
  const rule = (at: number, shade = 0.75) => page.drawLine({ start: { x: MX, y: at }, end: { x: W - MX, y: at }, thickness: 0.5, color: rgb(shade, shade, shade) });
  const paragraph = (text: string, f: PDFFont, size: number, center: boolean) => {
    for (const l of wrap(f, text, size, width)) {
      ensure(size + 5);
      page.drawText(l, { x: center ? (W - f.widthOfTextAtSize(l, size)) / 2 : MX, y: y - size, size, font: f });
      y -= size + 5;
    }
    y -= 6;
  };

  const table = (columns: string[], rows: string[][]) => {
    const size = columns.length > 6 ? 7 : 8;
    const numeric = columns.map((_, i) => rows.length > 0 && rows.every((r) => !r[i] || r[i] === "—" || NUMERIC.test(r[i]!)));
    // largura proporcional ao conteúdo mais longo de cada coluna, com teto para o texto corrido não engolir os números
    const want = columns.map((c, i) => Math.min(220, Math.max(bold.widthOfTextAtSize(safe(bold, c), size), ...rows.map((r) => font.widthOfTextAtSize(safe(font, r[i] ?? ""), size))) + 8));
    const total = want.reduce((a, b) => a + b, 0);
    const widths = want.map((w) => (w * width) / total);
    const row = (cells: string[], f: PDFFont) => {
      const wrapped = columns.map((_, i) => wrap(f, cells[i] ?? "", size, widths[i]! - 8));
      const height = Math.max(...wrapped.map((c) => c.length)) * (size + 3) + 4;
      let x = MX;
      wrapped.forEach((c, i) => {
        c.forEach((t, n) => page.drawText(t, { x: numeric[i] ? x + widths[i]! - 4 - f.widthOfTextAtSize(t, size) : x + 4, y: y - (size + 3) * (n + 1) + 2, size, font: f }));
        x += widths[i]!;
      });
      y -= height;
      rule(y, 0.85);
    };
    const heightOf = (cells: string[], f: PDFFont) => Math.max(...columns.map((_, i) => wrap(f, cells[i] ?? "", size, widths[i]! - 8).length)) * (size + 3) + 4;
    ensure(heightOf(columns, bold) + 24);
    row(columns, bold);
    for (const r of rows) {
      if (y - heightOf(r, font) < bottom) { newPage(); row(columns, bold); }
      row(r, font);
    }
    y -= 12;
  };

  paragraph(input.title, bold, 13, true);
  for (const b of input.blocks) {
    if ("heading" in b) { ensure(50); y -= 4; paragraph(b.heading, bold, 10, false); }
    else if ("text" in b) paragraph(b.text, b.bold ? bold : font, b.size ?? 10, Boolean(b.center));
    else if ("columns" in b) table(b.columns, b.rows);
    else {
      ensure(60);
      y -= 40;
      page.drawLine({ start: { x: W / 2 - 120, y }, end: { x: W / 2 + 120, y }, thickness: 0.6, color: rgb(0.2, 0.2, 0.2) });
      y -= 4;
      paragraph(b.signature, font, 9, true);
    }
  }

  pages.forEach((p, idx) => {
    page = p;
    let hy = H - TOP;
    if (logo && lh?.logo) {
      const s = imageSize(lh.logo) ?? { width: logo.width, height: logo.height };
      const w = (logoH * s.width) / s.height;
      p.drawImage(logo, { x: (W - w) / 2, y: hy - logoH, width: w, height: logoH });
      hy -= logoH + 4;
    }
    for (const l of head) {
      const t = safe(font, l);
      p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 10)) / 2, y: hy - 10, size: 10, font });
      hy -= 12;
    }
    rule(hy - 5);
    let fy = BOTTOM + 14 + foot.length * 11;
    rule(fy + 4);
    for (const l of foot) {
      const t = safe(font, l);
      fy -= 11;
      p.drawText(t, { x: (W - font.widthOfTextAtSize(t, 8)) / 2, y: fy + 2, size: 8, font });
    }
    const n = `Página ${idx + 1} de ${pages.length}`;
    p.drawText(n, { x: (W - font.widthOfTextAtSize(n, 8)) / 2, y: BOTTOM - 4, size: 8, font });
  });
  return pdf.save();
}
