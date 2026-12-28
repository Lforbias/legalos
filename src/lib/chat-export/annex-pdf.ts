import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { chatDate, mediaKind } from "./parse";

export type AnnexMessage = { sentAt: string; author: string | null; body: string; mediaName: string | null; marked: boolean; transcript: string | null; image?: Buffer | null; mediaSha256?: string | null };

export type AnnexInput = {
  title: string;
  header: string[];
  footer: string;
  /** Blocos em sequência: cada um é o trecho marcado com as mensagens ao redor. */
  blocks: AnnexMessage[][];
};

/** Anexo em PDF (A4) dos trechos marcados, com data, autor e arquivo de origem. */
export async function buildAnnexPdf(input: AnnexInput): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595, H = 842, margin = 48, size = 10, line = 13, width = W - margin * 2 - 10;
  // As fontes padrão só têm WinAnsi: emoji e afins viram "?"; o original continua guardado.
  const clean = (v: string) => v.replace(/[\u200d\ufe0f\u200e\u200f]/g, "").replace(/\t/g, " ").replace(/[^\n\x20-\x7E\xA0-\xFF–—‘’“”•…]/gu, "?");
  const wrap = (text: string, f: PDFFont, s: number, max: number) => {
    const out: string[] = [];
    for (const paragraph of clean(text).split("\n")) {
      let cur = "";
      for (const word of paragraph.split(" ")) {
        let w = word;
        while (f.widthOfTextAtSize(w, s) > max) {
          let n = w.length - 1;
          while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), s) > max) n--;
          if (cur) { out.push(cur); cur = ""; }
          out.push(w.slice(0, n));
          w = w.slice(n);
        }
        const next = cur ? `${cur} ${w}` : w;
        if (f.widthOfTextAtSize(next, s) > max) { out.push(cur); cur = w; } else cur = next;
      }
      out.push(cur);
    }
    return out;
  };

  let page = doc.addPage([W, H]);
  let y = H - margin;
  const room = (needed: number) => {
    if (y - needed >= margin) return;
    page = doc.addPage([W, H]);
    y = H - margin;
  };
  const write = (text: string, opts: { f?: PDFFont; s?: number; gray?: boolean; mark?: boolean } = {}) => {
    const f = opts.f ?? font, s = opts.s ?? size;
    for (const l of wrap(text, f, s, width)) {
      room(line);
      if (opts.mark) page.drawRectangle({ x: margin, y: y - 3, width: 3, height: line, color: rgb(0.85, 0.14, 0.23) });
      page.drawText(l, { x: margin + 10, y, size: s, font: f, color: opts.gray ? rgb(0.4, 0.4, 0.44) : rgb(0.08, 0.09, 0.13) });
      y -= line;
    }
  };

  write(input.title, { f: bold, s: 14 });
  y -= 4;
  for (const h of input.header) write(h, { gray: true, s: 9 });

  for (const [i, block] of input.blocks.entries()) {
    y -= 10;
    room(line * 3);
    write(`Trecho ${i + 1} de ${input.blocks.length}`, { f: bold, s: 11 });
    for (const m of block) {
      y -= 4;
      room(line * 2);
      const mark = m.marked;
      write(`${chatDate(m.sentAt)} — ${m.author ?? "Aviso do aplicativo"}${mark ? "  [MARCADA]" : ""}`, { f: bold, mark, gray: !mark });
      if (m.mediaName) {
        const label = { audio: "Áudio", image: "Imagem", video: "Vídeo", file: "Arquivo" }[mediaKind(m.mediaName)];
        write(`${label}: ${m.mediaName}`, { mark, gray: true });
        if (m.mediaSha256) write(`SHA-256 deste arquivo: ${m.mediaSha256}`, { mark, gray: true, s: 7 });
      }
      if (m.body) write(m.body, { mark, gray: !mark });
      if (m.transcript) write(`Transcrição automática (conferir com o áudio): ${m.transcript}`, { mark });
      if (m.image) {
        try {
          const img = m.image[0] === 0x89 ? await doc.embedPng(m.image) : await doc.embedJpg(m.image);
          const k = Math.min(1, 260 / img.width, 320 / img.height);
          room(img.height * k + 8);
          page.drawImage(img, { x: margin + 10, y: y - img.height * k + line - 4, width: img.width * k, height: img.height * k });
          y -= img.height * k + 6;
        } catch {
          write("(imagem não pôde ser reproduzida; está no arquivo original)", { mark, gray: true });
        }
      }
    }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(clean(`${input.footer} · página ${i + 1} de ${pages.length}`), { x: margin, y: 24, size: 7, font, color: rgb(0.4, 0.4, 0.44) }));
  return Buffer.from(await doc.save());
}
