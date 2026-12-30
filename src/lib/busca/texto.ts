/** Tratamento do texto publicado no DJEN antes de ir para a tela pública. Funções puras. */
import { maskSensitive } from "@/lib/ai/mask";
import { LIMITES, type ResultadoDecisao } from "./types";

const ENTIDADES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ordm: "º", ordf: "ª", sect: "§", ndash: "–", mdash: "—", shy: "" };
const ACENTOS: Record<string, string> = { acute: "\u0301", grave: "\u0300", circ: "\u0302", tilde: "\u0303", cedil: "\u0327", uml: "\u0308" };

/** O texto do Diário às vezes vem em HTML: deixa só o texto, com CPF, CNPJ e e-mail ocultos. */
export function textoLimpo(bruto: string): string {
  const t = bruto
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<\/?[a-z!][^>]*>/gi, " ")
    .replace(/&#(x?)([0-9a-f]+);/gi, (m, x: string, n: string) => {
      const c = parseInt(n, x ? 16 : 10);
      // metade de par substituto (D800–DFFF) não é texto e o banco recusa
      return c > 0 && c <= 0x10ffff && (c < 0xd800 || c > 0xdfff) ? String.fromCodePoint(c) : " ";
    })
    .replace(/&([a-z])(acute|grave|circ|tilde|cedil|uml);/gi, (_, letra: string, a: string) => (letra + ACENTOS[a.toLowerCase()]).normalize("NFC"))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTIDADES[n.toLowerCase()] ?? m)
    .replace(/[\u0000\u00ad\u200b-\u200d\u2060\ufeff]/g, "") // invisíveis quebrariam a ocultação de CPF
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return ocultar(t);
}

/** `maskSensitive` mais as grafias que aparecem no Diário: CPF com espaços ou travessão e CNPJ com letras. */
const ocultar = (t: string) =>
  maskSensitive(t)
    .replace(/\b\d{3}\s*\.\s*\d{3}\s*\.\s*\d{3}\s*[-–—/]?\s*\d{2}\b/g, "[CPF]")
    .replace(/(CPF\D{0,20}?)\d{3}[\s.]*\d{3}[\s.]*\d{3}\s*[-–—/]?\s*\d{2}\b/gi, "$1[CPF]")
    .replace(/\b[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}\s*[-–—]\s*\d{2}\b/g, "[CNPJ]");

export const emSegredo = (texto: string) => /segredo de justica/.test(semAcento(texto));

const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");

/**
 * Resultado de uma sentença pelo dispositivo; null quando não dá para reconhecer.
 * Mesmas expressões de `outcomeOf` (jurimetry.service), copiadas para a área pública não carregar serviços de escritório.
 */
export function resultadoDecisao(texto: string): ResultadoDecisao | null {
  const t = semAcento(texto);
  if (/homologo (o )?acordo|homologad[oa] (o )?acordo/.test(t)) return "acordo";
  if (/julgo (os pedidos )?parcialmente procedente|parcialmente procedentes? (o|os) pedido|procedentes? em parte/.test(t)) return "parcial";
  if (/julgo (totalmente )?improcedente|julgo improcedentes|improcedentes? (o|os) pedido|rejeito (o|os) pedido/.test(t)) return "improcedente";
  if (/julgo (totalmente )?procedente|julgo procedentes|procedentes? (o|os) pedido|acolho (o|os) pedido/.test(t)) return "procedente";
  if (/extingo o processo sem (resolucao|julgamento) d[oe] merito|sem resolucao do merito/.test(t)) return "extinto";
  return null;
}

const DISPOSITIVO = /julgo\s|homologo\s|extingo\s|(ante o|diante do) exposto|isto posto|posto isso|(nego|dou) (parcial )?provimento|acordam\s/i;

/** Até LIMITES.trecho caracteres, a partir do dispositivo (ou do começo). Recebe texto já limpo. */
export function trechoDe(limpo: string): string | null {
  const t = limpo.replace(/\s+/g, " ").trim();
  if (!t) return null;
  const inicio = Math.max(0, t.search(DISPOSITIVO));
  const corpo = t.slice(inicio);
  const antes = inicio ? "…" : "";
  const max = LIMITES.trecho - antes.length;
  return antes + (corpo.length > max ? `${corpo.slice(0, max - 1).trimEnd()}…` : corpo);
}
