/**
 * Selo contra o golpe do falso advogado: acha, numa mensagem do cliente, o que pode ser dado de pagamento ou de contato
 * (Pix Copia e Cola, chave Pix, telefone) e compara com os canais oficiais do escritório. Funções puras, sem banco.
 * Na dúvida, o resultado é sempre "não reconhecido": um "confere" errado faria o cliente pagar o golpe.
 */
import { phoneCandidates, normalizeWaId } from "@/lib/whatsapp/phone";
import { isValidCnpj, isValidCpf } from "@/lib/validation/br-documents";

export type ItemKind = "EMV" | "EVP" | "EMAIL" | "NUMBER";
export type Item = { kind: ItemKind; value: string };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/gi;
// 10 a 14 dígitos com pontuação de telefone/CPF/CNPJ (número de processo e linha de boleto são maiores e ficam de fora)
const NUMBER = /(?<![\w,])\+?\(?\d(?:[\d()./ -]{0,24}\d)?(?![\w,])/g;
const DATE = /\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g;
const CONTEXT = /\bpix\b|\bpag(ar|ue|uei|o|amento)\b|transfer|deposit|\btaxa\b|golpe|\bchave\b|boleto|alvar[aá]|cobr(an[cç]a|aram|ando)|confer|verific|(é|e) (de )?voc[eê]s|esse (n[uú]mero|contato)/i;
const OWN = /\b(meu|minha)s?\s+(chave|pix|cpf|cnpj|n[uú]mero|telefone|celular|whats\w*|e-?mail|conta)\b/i;

/** Lê o Copia e Cola (formato EMV, campos id+tamanho+valor). Devolve null se o texto não fechar certinho ou repetir campo. */
function tlv(s: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    const head = /^(\d{2})(\d{2})/.exec(s.slice(i, i + 4));
    if (!head) return null;
    const len = Number(head[2]);
    const value = s.slice(i + 4, i + 4 + len);
    if (value.length !== len || out.has(head[1]!)) return null;
    out.set(head[1]!, value);
    i += 4 + len;
  }
  return out;
}

/** Chave Pix de um Copia e Cola estático. Cobrança dinâmica (endereço no lugar da chave) devolve null. */
export function emvPixKey(emv: string): string | null {
  const root = tlv(emv);
  if (!root) return null;
  const keys: string[] = [];
  for (let id = 26; id <= 51; id++) {
    const block = root.get(String(id));
    if (block === undefined) continue;
    const sub = tlv(block);
    if (!sub || sub.get("00")?.toLowerCase() !== "br.gov.bcb.pix" || sub.has("25") || !sub.get("01")) return null;
    keys.push(sub.get("01")!);
  }
  return keys.length === 1 ? keys[0]! : null;
}

export function findItems(text: string): Item[] {
  const items: Item[] = [];
  let rest = text;
  const take = (re: RegExp, kind: ItemKind, clean: (m: string) => string | null) => {
    rest = rest.replace(re, (m) => {
      const value = clean(m);
      if (value === null) return m;
      items.push({ kind, value });
      return " \u0000 ";
    });
  };
  // o Copia e Cola tem espaços no nome do recebedor e pode chegar quebrado em linhas
  const flat = text.replace(/[\r\n]+/g, "");
  const start = flat.indexOf("000201");
  if (start >= 0) {
    rest = flat;
    take(/000201.*?6304[0-9a-f]{4}/gi, "EMV", (m) => m);
    // começou um Copia e Cola que não termina: fica como não reconhecido
    take(/000201.*$/s, "EMV", (m) => m);
  }
  take(UUID, "EVP", (m) => m.toLowerCase());
  take(EMAIL, "EMAIL", (m) => m.toLowerCase());
  rest = rest.replace(DATE, " \u0000 ");
  take(NUMBER, "NUMBER", (m) => {
    const d = m.replace(/\D/g, "");
    return d.length >= 10 && d.length <= 14 ? d : null;
  });
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(`${i.kind}:${i.value}`) && seen.add(`${i.kind}:${i.value}`)).slice(0, 10);
}

/** Há algo na mensagem, além dos próprios itens, que não sabemos conferir (link, conta bancária)? */
export const hasUncheckable = (text: string) => /https?:\/\/|www\.|\bag[eê]ncia\b|\bconta\s*(corrente|:|n[º°o.]?\s*\d|\d)/i.test(text);

export type Own = { linked: boolean; document: string | null; phones: string[]; email: string | null };

/**
 * Decide se vale conferir. Copia e Cola e chave aleatória sempre; telefone, CPF, CNPJ e e-mail só com assunto de
 * pagamento/golpe na mensagem, ou quando um cliente já cadastrado manda o dado sozinho. Dado do próprio cliente não conta.
 */
export function itemsToCheck(text: string, own: Own): Item[] {
  const items = findItems(text);
  const mine = new Set(own.phones.flatMap((p) => { const w = normalizeWaId(p); return w ? phoneCandidates(w) : []; }));
  const doc = (own.document ?? "").replace(/\D/g, "");
  const notMine = items.filter((i) => {
    if (i.kind === "EMAIL") return i.value !== own.email?.trim().toLowerCase();
    if (i.kind !== "NUMBER") return true;
    const w = normalizeWaId(i.value);
    return i.value !== doc && !(w && mine.has(w));
  });
  const strong = notMine.some((i) => i.kind === "EMV" || i.kind === "EVP");
  if (strong) return notMine;
  if (!notMine.length || OWN.test(text)) return [];
  if (CONTEXT.test(text)) return notMine;
  // mensagem só com o dado (encaminhada como o aviso pede)
  const bare = text.trim().replace(EMAIL, "").replace(NUMBER, "").trim() === "";
  if (!bare || !own.linked) return [];
  return notMine.filter((i) => {
    if (i.kind === "EMAIL") return Boolean(own.email);
    return !(!doc && (isValidCpf(i.value) || isValidCnpj(i.value)));
  });
}

export type Official = { keys: string[]; phones: string[]; openCharges: string[] };

const normKey = (k: string) => {
  const t = k.trim().toLowerCase();
  return t.includes("@") || /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(t) ? t : t.replace(/\D/g, "");
};

export type Checked = Item & { known: boolean };

export function checkItems(items: Item[], official: Official): Checked[] {
  const keys = new Set(official.keys.map(normKey).filter(Boolean));
  const phones = new Set(official.phones.flatMap((p) => { const w = normalizeWaId(p); return w ? phoneCandidates(w) : []; }));
  const charges = new Set(official.openCharges.map((c) => c.replace(/[\r\n]+/g, "").trim()));
  return items.map((i) => {
    let known = false;
    if (i.kind === "EMV") {
      const key = emvPixKey(i.value);
      known = charges.has(i.value) || (key !== null && keys.has(normKey(key)));
    } else if (i.kind === "NUMBER") {
      const w = normalizeWaId(i.value);
      known = keys.has(i.value) || Boolean(w && phones.has(w)) || Boolean(w && keys.has(w));
    } else known = keys.has(i.value);
    return { ...i, known };
  });
}

const LABEL: Record<ItemKind, string> = { EMV: "Pix Copia e Cola", EVP: "chave Pix aleatória", EMAIL: "e-mail", NUMBER: "número (telefone, CPF ou CNPJ)" };

/** Para guardar e mostrar à equipe: tipo + 4 últimos caracteres. */
export const maskItem = (i: Item) => `${LABEL[i.kind]} final ${i.value.slice(-4)}`;
