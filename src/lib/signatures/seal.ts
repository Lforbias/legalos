import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { MAX_PDF_PAGES } from "./legalos";

export type CertSigner = {
  position: number;
  name: string;
  cpfMasked: string | null;
  channelLabel: string; // "E-mail j***@x.com" / "WhatsApp (**) *****-1234"
  signedAt: Date;
  ip: string | null;
  userAgent: string | null;
  typedName: string | null;
  codeHashShort: string | null;
  /** Só quando o pedido exigiu documento: o que foi conferido e por quem. */
  identity?: { ocrLabel: string; approvedAt: Date; reviewerName: string | null; files: { label: string; sha256: string }[]; face?: { livenessLabel: string; matchScore: number | null } | null } | null;
};
export type CertData = {
  requestId: string;
  title: string;
  orgName: string;
  verifyUrl: string;
  originalSha256: string;
  createdAt: Date;
  completedAt: Date;
  consentTextHash: string;
  signers: CertSigner[];
  /** Selo ICP-Brasil do escritório que será aplicado ao arquivo (assinatura digital do PDF). */
  icp?: { subject: string; issuer: string | null; serial: string; tsaHost: string | null };
};

/** Abre o PDF para conferir que é válido, não está cifrado e cabe no limite de páginas. Devolve o nº de páginas. */
export async function inspectPdf(buffer: Buffer): Promise<{ pages: number }> {
  let pages: number;
  try {
    const doc = await PDFDocument.load(buffer, { ignoreEncryption: false, updateMetadata: false });
    pages = doc.getPageCount(); // PDF malformado pode falhar só aqui
  } catch {
    throw new Error("PDF_INVALID");
  }
  if (pages < 1) throw new Error("PDF_INVALID");
  if (pages > MAX_PDF_PAGES) throw new Error("PDF_TOO_MANY_PAGES");
  return { pages };
}

const utc = (d: Date) => `${d.toISOString().replace("T", " ").slice(0, 19)} UTC`;

function encodable(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text.replace(/[\r\n\t]+/g, " ")) {
    try { font.encodeText(ch); out += ch; } catch { out += "?"; }
  }
  return out;
}

/** PDF selado: páginas originais + página(s) de certificado de conclusão. Determinístico para as mesmas entradas. */
export async function sealPdf(original: Buffer, cert: CertData): Promise<Buffer> {
  const doc = await PDFDocument.load(original, { updateMetadata: false });
  doc.setProducer("LegalOS — assinatura eletrônica");
  doc.setModificationDate(cert.completedAt);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const qr = await doc.embedPng(await QRCode.toBuffer(cert.verifyUrl, { margin: 1, width: 220, errorCorrectionLevel: "M" }));

  const W = 595.28, H = 841.89, M = 48;
  const originalPages = doc.getPageCount();
  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const ensure = (h: number) => { if (y - h < M + 24) newPage(); };
  const wrap = (text: string, f: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    for (const para of encodable(f, text).split("\n")) {
      let line = "";
      for (const word of para.split(" ")) {
        // palavra maior que a linha (hash, URL): quebra por caractere
        const chunks: string[] = [];
        let w = word;
        while (f.widthOfTextAtSize(w, size) > width) {
          let n = w.length;
          while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
          chunks.push(w.slice(0, n));
          w = w.slice(n);
        }
        chunks.push(w);
        for (const c of chunks) {
          const t = line ? `${line} ${c}` : c;
          if (f.widthOfTextAtSize(t, size) <= width) line = t;
          else { if (line) lines.push(line); line = c; }
        }
      }
      lines.push(line);
    }
    return lines;
  };
  const write = (text: string, o: { f?: PDFFont; size?: number; x?: number; width?: number; color?: [number, number, number]; gap?: number } = {}) => {
    const f = o.f ?? font, size = o.size ?? 9.5, x = o.x ?? M, width = o.width ?? W - M - x;
    for (const ln of wrap(text, f, size, width)) {
      ensure(size + 4);
      y -= size + 3;
      page.drawText(ln, { x, y, size, font: f, color: rgb(...(o.color ?? [0.1, 0.1, 0.12])) });
    }
    y -= o.gap ?? 2;
  };

  page.drawRectangle({ x: 0, y: H - 78, width: W, height: 78, color: rgb(0.07, 0.2, 0.36) });
  page.drawText("Certificado de conclusão de assinatura eletrônica", { x: M, y: H - 42, size: 16, font: bold, color: rgb(1, 1, 1) });
  page.drawText(encodable(font, `LegalOS · ${cert.orgName}`), { x: M, y: H - 62, size: 10, font, color: rgb(0.85, 0.9, 0.96) });
  y = H - 78 - 14;

  write("Documento", { f: bold, size: 11, gap: 1 });
  write(cert.title, { size: 11, gap: 4 });
  write(`ID do pedido: ${cert.requestId}`, { f: mono, size: 9 });
  write(`Criado em: ${utc(cert.createdAt)}`);
  write(`Concluído em: ${utc(cert.completedAt)}`, { gap: 6 });
  write("SHA-256 do PDF original (antes da assinatura)", { f: bold, gap: 1 });
  write(cert.originalSha256, { f: mono, size: 8.5, gap: 6 });

  // QR de verificação
  const qrSize = 92;
  ensure(qrSize + 40);
  page.drawImage(qr, { x: W - M - qrSize, y: y - qrSize + 6, width: qrSize, height: qrSize });
  const qrTop = y;
  write("Verificação pública", { f: bold, width: W - 2 * M - qrSize - 12, gap: 1 });
  write("Confira a autenticidade deste arquivo em:", { width: W - 2 * M - qrSize - 12 });
  write(cert.verifyUrl, { f: mono, size: 8.5, width: W - 2 * M - qrSize - 12, color: [0.05, 0.25, 0.6] });
  write("Na página, envie este PDF: o hash é calculado no seu navegador e comparado com o registrado.", { size: 8.5, width: W - 2 * M - qrSize - 12 });
  y = Math.min(y, qrTop - qrSize + 2) - 8;

  write("Assinaturas", { f: bold, size: 11, gap: 3 });
  for (const s of cert.signers) {
    ensure(s.identity ? 230 : 110);
    page.drawLine({ start: { x: M, y: y - 2 }, end: { x: W - M, y: y - 2 }, thickness: 0.5, color: rgb(0.75, 0.78, 0.82) });
    y -= 6;
    write(`${s.position}. ${s.name}${s.cpfMasked ? `  ·  CPF ${s.cpfMasked}` : ""}`, { f: bold, size: 10.5, gap: 1 });
    write(`Assinou em ${utc(s.signedAt)}`);
    write(`Verificado por código enviado ao canal: ${s.channelLabel}`);
    if (s.typedName) write(`Nome digitado como manifestação de vontade: ${s.typedName}`);
    write(`Endereço IP: ${s.ip ?? "não registrado"}`);
    if (s.userAgent) write(`Navegador: ${s.userAgent.slice(0, 160)}`, { size: 8.5 });
    if (s.codeHashShort) write(`Hash do código verificado: ${s.codeHashShort}…`, { f: mono, size: 8.5 });
    if (s.identity) {
      write(`Identidade: documento com foto e selfie enviados; leitura automática (OCR): ${s.identity.ocrLabel}. Aprovada por ${s.identity.reviewerName ?? "pessoa do escritório"} em ${utc(s.identity.approvedAt)} após conferir as imagens.`, { size: 9 });
      for (const f of s.identity.files) write(`SHA-256 · ${f.label}: ${f.sha256}`, { f: mono, size: 7.5, gap: 1 });
      if (s.identity.face) write(`Selfie guiada: ${s.identity.face.livenessLabel}${s.identity.face.matchScore != null ? `; semelhança com a foto do documento: ${s.identity.face.matchScore}/100` : ""} (indício calculado no aparelho do signatário, sem envio a terceiros).`, { size: 8.5 });
      write("A conferência do rosto e a decisão final foram de pessoa do escritório; o resultado automático é só indício e não vale como perícia.", { size: 8.5 });
    }
    y -= 4;
  }

  ensure(120);
  write("Como esta assinatura foi coletada", { f: bold, size: 11, gap: 2 });
  write("Assinatura eletrônica (Lei 14.063/2020 e MP 2.200-2/2001, art. 10, § 2º): cada signatário recebeu um link pessoal e de uso único, leu o documento, digitou o nome, aceitou o termo de ciência e confirmou o código de 6 dígitos enviado ao e-mail ou WhatsApp cadastrado. Data e hora, IP e navegador foram registrados em trilha de eventos encadeada por hash. Não é assinatura com certificado ICP-Brasil.", { size: 9 });
  write(`Termo de ciência aceito (hash SHA-256): ${cert.consentTextHash}`, { f: mono, size: 8, gap: 4 });

  if (cert.icp) {
    write("Assinatura digital ICP-Brasil do escritório", { f: bold, size: 11, gap: 2 });
    write(`Este arquivo recebe a assinatura digital do escritório com certificado ICP-Brasil: ${cert.icp.subject}${cert.icp.issuer ? ` (emissor: ${cert.icp.issuer})` : ""}, série ${cert.icp.serial}. Confira o painel de assinaturas do leitor de PDF. Esta assinatura vale para o escritório; as assinaturas dos signatários acima são eletrônicas simples.`, { size: 9 });
    if (cert.icp.tsaHost) write(`Carimbo do tempo (RFC 3161) solicitado a ${cert.icp.tsaHost}.`, { size: 9 });
  }
  const all = doc.getPages();
  const certPages = all.slice(originalPages);
  certPages.forEach((p, i) => p.drawText(`Certificado ${i + 1}/${certPages.length} · pedido ${cert.requestId} · LegalOS`, { x: M, y: 28, size: 7.5, font, color: rgb(0.45, 0.47, 0.5) }));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
