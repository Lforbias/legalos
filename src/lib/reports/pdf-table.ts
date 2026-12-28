import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** Tabela simples em PDF (A4 deitado), com quebra de linha e cabeçalho repetido em cada página. */
export async function toPdfTable(title: string, headers: string[], rows: (string | number | null | undefined)[][], widths: number[], subtitle?: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const size = 8, line = 10, margin = 30, W = 842, H = 595;
  // As fontes padrão só têm WinAnsi: emoji e afins virariam erro na geração.
  const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").replace(/[^\x20-\x7E\xA0-\xFF–—‘’“”•…]/g, "?");
  const wrap = (text: string, width: number, f = font) => {
    const out: string[] = [];
    let cur = "";
    for (const word of text.split(" ")) {
      let w = word;
      while (f.widthOfTextAtSize(w, size) > width) {
        let n = w.length - 1;
        while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
        if (cur) { out.push(cur); cur = ""; }
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      const next = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > width) { out.push(cur); cur = w; } else cur = next;
    }
    out.push(cur);
    return out;
  };
  let page = doc.addPage([W, H]), y = H - margin;
  const draw = (cells: string[], f = font) => {
    const lines = cells.map((c, i) => wrap(c, widths[i]! - 6, f));
    const height = Math.max(...lines.map((l) => l.length)) * line + 4;
    let x = margin;
    lines.forEach((l, i) => { l.forEach((t, n) => page.drawText(t, { x, y: y - line * (n + 1) + 2, size, font: f })); x += widths[i]!; });
    y -= height;
    page.drawLine({ start: { x: margin, y }, end: { x: W - margin, y }, thickness: 0.4, color: rgb(0.8, 0.8, 0.8) });
    return height;
  };
  page.drawText(clean(title), { x: margin, y: y - 12, size: 13, font: bold });
  y -= 24;
  if (subtitle) for (const l of wrap(clean(subtitle), W - margin * 2)) { page.drawText(l, { x: margin, y: y - size, size, font }); y -= line + 2; }
  draw(headers.map(clean), bold);
  for (const r of rows) {
    const cells = headers.map((_, i) => clean(r[i]));
    const need = Math.max(...cells.map((c, i) => wrap(c, widths[i]! - 6).length)) * line + 4;
    if (y - need < margin) { page = doc.addPage([W, H]); y = H - margin; draw(headers.map(clean), bold); }
    draw(cells);
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const n = `Página ${i + 1} de ${pages.length}`;
    p.drawText(n, { x: W - margin - font.widthOfTextAtSize(n, size), y: 14, size, font });
  });
  return doc.save();
}
