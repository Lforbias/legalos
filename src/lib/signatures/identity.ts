import { isValidCpf, sha256Hex } from "./legalos";

/**
 * Verificação de identidade (opcional) da assinatura própria: regras puras, sem banco nem rede.
 * O OCR só compara CPF e nome do documento com o cadastro. A selfie guiada (face.ts) traz prova de vida e semelhança com a foto do documento como INDÍCIO; quem confere e decide é uma pessoa do escritório.
 */
export const IDENTITY_KINDS = ["FRONT", "BACK", "SELFIE"] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];
export const IDENTITY_KIND_LABEL: Record<IdentityKind, string> = { FRONT: "Frente do documento", BACK: "Verso do documento", SELFIE: "Selfie" };

/** Cada imagem até 3 MB (o navegador reduz a foto antes de enviar); 3 imagens cabem no limite de 10 MB do corpo bufferizado pelo Next. */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_IDENTITY_BODY_BYTES = 9.6 * 1024 * 1024;
export const MIN_IMAGE_SIDE = 480;
export const MAX_IMAGE_SIDE = 9000;
export const MAX_IMAGE_PIXELS = 40_000_000;
/** Tentativas de envio por signatário (incluindo as substituídas antes da revisão e as reprovadas). */
export const MAX_IDENTITY_ATTEMPTS = 6;
/** Enviado e ainda sem revisão: os arquivos são apagados em 90 dias, aconteça o que acontecer. */
export const PENDING_RETENTION_DAYS = 90;
/** Arquivos de uma conferência reprovada: apagados em 30 dias. */
export const REJECTED_RETENTION_DAYS = 30;
const DAY = 86_400_000;

export type SniffedImage = { mime: "image/jpeg" | "image/png"; ext: "jpg" | "png"; width: number; height: number };

/** Confere o conteúdo real (assinatura do arquivo e cabeçalho com as dimensões), nunca o nome nem o tipo informado pelo navegador. */
export function sniffImage(buf: Buffer): SniffedImage | null {
  if (buf.length > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && buf.subarray(12, 16).toString("latin1") === "IHDR") {
    return { mime: "image/png", ext: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1]!;
      if (marker === 0xff) { i++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mime: "image/jpeg", ext: "jpg", height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

/** Mensagem de erro (para o signatário) ou null se a imagem serve. */
export function imageProblem(buf: Buffer, label: string): { message: string; image?: undefined } | { message?: undefined; image: SniffedImage } {
  if (buf.length === 0) return { message: `${label}: arquivo vazio.` };
  if (buf.length > MAX_IMAGE_BYTES) return { message: `${label}: a imagem precisa ter até ${MAX_IMAGE_BYTES / 1024 / 1024} MB.` };
  const img = sniffImage(buf);
  if (!img) return { message: `${label}: envie uma foto em JPEG ou PNG.` };
  if (Math.min(img.width, img.height) < MIN_IMAGE_SIDE) return { message: `${label}: a imagem está pequena demais. Tire a foto mais de perto e com boa luz.` };
  if (Math.max(img.width, img.height) > MAX_IMAGE_SIDE || img.width * img.height > MAX_IMAGE_PIXELS) return { message: `${label}: a imagem tem dimensões grandes demais.` };
  return { image: img };
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const PARTICLES = new Set(["de", "da", "do", "das", "dos", "e"]);

/** CPFs com dígitos verificadores válidos que aparecem no texto lido do documento (com ou sem pontuação). */
export function extractCpfs(text: string): string[] {
  const out = new Set<string>();
  const re = /(?<!\d)(\d{3})[.\s]?(\d{3})[.\s]?(\d{3})[-\s.]?(\d{2})(?!\d)/g;
  for (const m of text.matchAll(re)) {
    const d = `${m[1]}${m[2]}${m[3]}${m[4]}`;
    if (isValidCpf(d)) out.add(d);
  }
  return [...out];
}

function lev(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** Quanto do nome cadastrado aparece no texto do documento (0–100). Tolera 1 letra errada do OCR em palavras com 5+ letras. Primeiro e último nome são obrigatórios para `match`. */
export function nameEvidence(text: string, registeredName: string): { score: number; match: boolean } {
  const words = fold(text).split(" ").filter((w) => w.length >= 2);
  const wordSet = new Set(words);
  const tokens = fold(registeredName).split(" ").filter((t) => t.length >= 2 && !PARTICLES.has(t));
  if (tokens.length === 0 || words.length === 0) return { score: 0, match: false };
  const found = tokens.map((t) => wordSet.has(t) || (t.length >= 5 && words.some((w) => Math.abs(w.length - t.length) <= 1 && lev(w, t) <= 1)));
  const hit = found.filter(Boolean).length;
  const score = Math.round((hit / tokens.length) * 100);
  const firstLast = tokens.length >= 2 ? found[0]! && found[found.length - 1]! : found[0]!;
  return { score, match: firstLast && score >= 75 };
}

export type OcrVerdict = { ocrStatus: "MATCH" | "REVIEW" | "UNAVAILABLE"; cpfRead: boolean; cpfMatch: boolean; nameScore: number; nameMatch: boolean };

/** Compara o texto lido com o cadastro. MATCH exige CPF e nome; qualquer dúvida vira REVIEW. Nunca aprova sozinho. */
export function evaluateOcr(ocr: { status: string; text: string } | null, signer: { name: string; cpf: string | null }): OcrVerdict {
  if (!ocr || ocr.status === "UNAVAILABLE" || ocr.status === "FAILED") return { ocrStatus: "UNAVAILABLE", cpfRead: false, cpfMatch: false, nameScore: 0, nameMatch: false };
  const cpfs = extractCpfs(ocr.text);
  const registered = (signer.cpf ?? "").replace(/\D/g, "");
  const cpfMatch = registered.length === 11 && cpfs.includes(registered);
  const { score, match } = nameEvidence(ocr.text, signer.name);
  return { ocrStatus: cpfMatch && match ? "MATCH" : "REVIEW", cpfRead: cpfs.length > 0, cpfMatch, nameScore: score, nameMatch: match };
}

export { DECISION_LABEL, OCR_LABEL } from "./legalos-labels";

/** Dias que os arquivos aprovados ficam guardados (cifrados) depois da aprovação. `IDENTITY_RETENTION_DAYS`, padrão 365, entre 30 e 1825. */
export function identityRetentionDays(env: string | undefined = process.env.IDENTITY_RETENTION_DAYS): number {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 30), 1825) : 365;
}
export const retainUntilFor = (decision: "PENDING" | "APPROVED" | "REJECTED", from: Date, days = identityRetentionDays()): Date =>
  new Date(from.getTime() + (decision === "APPROVED" ? days : decision === "REJECTED" ? REJECTED_RETENTION_DAYS : PENDING_RETENTION_DAYS) * DAY);

/** Aviso exibido (e aceito) antes do envio das imagens; o hash dele vai para a trilha. Base legal e prazo precisam estar claros para o titular. */
export function identityNotice(office: string, days = identityRetentionDays()): string {
  return `Para conferir que é você quem assina, ${office} pede fotos do seu RG ou CNH (frente e, se houver, verso) e uma selfie. Fico ciente de que: (1) as imagens são usadas só para confirmar minha identidade neste documento (LGPD, art. 7º, V e VI: procedimentos ligados ao contrato e exercício regular de direitos); (2) o sistema lê o texto do documento por OCR, no próprio servidor do escritório, para comparar meu CPF e meu nome com o cadastro; na selfie ao vivo, o meu aparelho analisa o meu rosto (piscar, virar o rosto e semelhança com a foto do documento) com programas do próprio sistema, sem enviar imagem a serviços de terceiros; o resultado é só um indício, e uma pessoa do escritório confere as fotos e decide; (3) as imagens ficam cifradas, só quem confere no escritório as vê e são apagadas em até ${days} dias após a aprovação (antes disso, se eu pedir); (4) posso pedir ao escritório informações sobre esses dados ou a exclusão deles.`;
}
export const identityNoticeHash = (office: string, days = identityRetentionDays()): string => sha256Hex(`v1:${identityNotice(office, days)}`);
