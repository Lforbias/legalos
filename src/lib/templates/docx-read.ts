import JSZip from "jszip";
import type { LetterheadData } from "./letterhead";

/**
 * Lê de volta um .docx criado por `textToDocx` (texto e timbrado), para gerar o PDF que vai à assinatura.
 * Só serve para os documentos que o próprio LegalOS gerou: um Word editado por fora pode ter tabelas e formatação que se perderiam.
 */
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(parseInt(e.slice(e[1] === "x" ? 2 : 1), e[1] === "x" ? 16 : 10)) : ENTITIES[e.toLowerCase()] ?? m);

function paragraphs(xml: string): { text: string; title: boolean; pageNumber: boolean }[] {
  return [...xml.matchAll(/<w:p(?: [^>]*)?>([\s\S]*?)<\/w:p>/g)].map(([, body]) => ({
    title: /<w:pStyle w:val="Heading1"\/>/.test(body!),
    pageNumber: /<w:instrText[^>]*>\s*PAGE/.test(body!),
    text: [...body!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:br\/>/g)].map((m) => (m[0] === "<w:br/>" ? "\n" : unescapeXml(m[1] ?? ""))).join(""),
  }));
}

export async function readGeneratedDocx(buffer: Buffer): Promise<{ text: string; letterhead: LetterheadData }> {
  const zip = await JSZip.loadAsync(buffer);
  const read = async (pattern: RegExp) => (await Promise.all(zip.file(pattern).map((f) => f.async("string")))).flatMap(paragraphs);
  const body = await read(/^word\/document\.xml$/);
  const head = await read(/^word\/header\d*\.xml$/);
  const foot = await read(/^word\/footer\d*\.xml$/);
  const media = zip.file(/^word\/media\/.+\.(png|jpe?g)$/i)[0];
  const lines = (list: typeof head) => list.filter((p) => !p.pageNumber && p.text.trim()).map((p) => p.text).join("\n") || null;
  return {
    text: body.filter((p) => p.text.trim()).map((p) => (p.title ? `# ${p.text}` : p.text)).join("\n\n"),
    letterhead: {
      headerText: lines(head),
      footerText: lines(foot),
      logo: media ? await media.async("nodebuffer") : null,
      logoMime: media ? (/\.png$/i.test(media.name) ? "image/png" : "image/jpeg") : null,
      showPageNumbers: foot.some((p) => p.pageNumber),
    },
  };
}
