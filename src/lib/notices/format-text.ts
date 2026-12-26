/**
 * Texto da publicação em parágrafos, para leitura. Só muda espaços, quebras de linha e marcação HTML:
 * nenhuma palavra é acrescentada, retirada ou reordenada.
 */
const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// rótulos e aberturas que o diário costuma emendar na mesma linha
const BREAK_BEFORE = /\s+(?=(?:Processo(?: n[ºo°.]*)?:|Órgão:|Data de disponibilização:|Tipo de comunicação:|Meio:|Parte\(s\):|Advogado\(s\):|Polo Ativo:|Polo Passivo:|Teor (?:do ato|da comunicação):|Intimad[oa]\(s\)|DESPACHO\b|DECISÃO\b|SENTENÇA\b|ACÓRDÃO\b|ATO ORDINATÓRIO\b|Vistos[.,]))/g;
const LONG = 600;

function stripHtml(text: string) {
  if (!/<\/?[a-z][^>]*>|&[a-z#0-9]+;/i.test(text)) return text;
  return text
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code: string) => {
      if (code[0] !== "#") return ENTITIES[code.toLowerCase()] ?? all;
      const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    });
}

/** Parágrafo muito longo é dividido depois do ponto final, em blocos de leitura. */
function split(paragraph: string) {
  if (paragraph.length <= LONG) return [paragraph];
  const out: string[] = [];
  let current = "";
  for (const sentence of paragraph.split(/(?<=[a-záéíóúâêôãõç)]{3}[.;])\s+(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/)) {
    if (current && current.length + sentence.length > LONG) {
      out.push(current);
      current = sentence;
    } else current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) out.push(current);
  return out;
}

export function noticeParagraphs(content: string): string[] {
  return stripHtml(content)
    .replace(/\r/g, "")
    .replace(BREAK_BEFORE, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .filter(Boolean)
    .flatMap(split);
}
