/** Valor em reais por extenso ("mil quatrocentos e noventa reais"), a partir do texto decimal "1490.00". */
const UNITS = ["", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const HUNDREDS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];
const SCALES: [string, string][] = [["", ""], ["mil", "mil"], ["milhão", "milhões"], ["bilhão", "bilhões"]];

function group(n: number): string {
  if (n === 100) return "cem";
  const h = Math.floor(n / 100), r = n % 100;
  const rest = r < 20 ? UNITS[r]! : [TENS[Math.floor(r / 10)]!, UNITS[r % 10]!].filter(Boolean).join(" e ");
  return [HUNDREDS[h]!, rest].filter(Boolean).join(" e ");
}

function integer(n: number): string {
  if (n === 0) return "zero";
  const parts: { text: string; value: number }[] = [];
  for (let i = SCALES.length - 1; i >= 0; i--) {
    const g = Math.floor(n / 1000 ** i) % 1000;
    if (!g) continue;
    const [one, many] = SCALES[i]!;
    parts.push({ text: i === 1 && g === 1 ? "mil" : [group(g), g === 1 ? one : many].filter(Boolean).join(" "), value: g });
  }
  // "e" antes do último grupo quando ele é menor que 100 ou centena redonda
  return parts.reduce((s, p, i) => (i === 0 ? p.text : `${s}${i === parts.length - 1 && (p.value < 100 || p.value % 100 === 0) ? " e " : " "}${p.text}`), "");
}

export function moneyInWords(value: string): string {
  const [int = "0", frac = ""] = value.split(".");
  const reais = Number(int), cents = Number(frac.padEnd(2, "0").slice(0, 2));
  const out: string[] = [];
  if (reais > 0) out.push(`${integer(reais)}${reais % 1_000_000 === 0 ? " de" : ""} ${reais === 1 ? "real" : "reais"}`);
  if (cents > 0) out.push(`${integer(cents)} ${cents === 1 ? "centavo" : "centavos"}`);
  return out.join(" e ") || "zero real";
}
