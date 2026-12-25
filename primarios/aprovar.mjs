// Aprovação por código. A frase é tratada aqui, no servidor, e nunca chega à IA.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const NUMEROS = { zero: "0", um: "1", uma: "1", dois: "2", duas: "2", tres: "3", quatro: "4", cinco: "5", seis: "6", meia: "6", sete: "7", oito: "8", nove: "9" };
const RESERVADAS = new Set(["aprovar", "aprovo", "autorizo", "autorizar", "recusar", "cancelar", "confirmo", "codigo", "sim", "nao", "pode"]);
export const limpar = (t) => String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
// "um dois três 4 5 6" e "123 456" viram "123456".
function juntarNumeros(t) {
  const p = limpar(t).split(" ").map((w) => NUMEROS[w] ?? w);
  return p.join(" ").replace(/\b\d+(?: \d+)+\b/g, (m) => { const j = m.replace(/ /g, ""); return j.length === 6 ? j : m.replace(/^(\d{1,2}) ((?:\d ?)+)$/, (x, i, r) => (r.replace(/ /g, "").length === 6 ? `${i} ${r.replace(/ /g, "")}` : x)); });
}
const resumo = (sal, c) => createHmac("sha256", sal).update(c).digest();

export function novoCodigo(escolhido) {
  const codigo = String(escolhido ?? "").trim() ? limpar(escolhido) : String(randomInt(0, 1_000_000)).padStart(6, "0");
  if (!/^(\d{6}|(?=.*[a-z])[a-z0-9]{4,30})$/.test(codigo) || RESERVADAS.has(codigo)) throw new Error("Use 6 números ou uma palavra-chave de 4 letras ou mais, sem espaços e que não seja um comando.");
  const sal = randomBytes(16).toString("hex");
  return { codigo, guardar: { sal, hash: resumo(sal, codigo).toString("hex") } };
}
export function confere(guardado, palavra) {
  if (!guardado?.hash) return false;
  return timingSafeEqual(resumo(guardado.sal, palavra), Buffer.from(guardado.hash, "hex"));
}

const PEDE_APROVAR = /^(?:sim )?(?:pode )?(?:aprovar|aprova|aprovo|aprovado|autorizar|autoriza|autorizo|confirmar|confirmo)\b|\bpode aprovar\b|\beu autorizo\b/;
const PEDE_RECUSAR = /^(?:pode )?(?:recusar|recusa|recuso|cancela|cancelar)(?: (?:o )?pedido)?(?: (\d{1,2}))?$/;

/** Lê a frase: tem o código? pede para aprovar ou recusar? qual item da fila? */
export function entender(frase, guardado) {
  const n = juntarNumeros(frase);
  const palavras = n.split(" ");
  const codigo = palavras.find((w) => confere(guardado, w)) ?? null;
  const recusar = PEDE_RECUSAR.exec(n);
  const item = palavras.find((w) => /^\d{1,2}$/.test(w));
  return { temCodigo: Boolean(codigo), aprovar: PEDE_APROVAR.test(n), recusar: Boolean(recusar), item: item ? Number(item) : null, curta: palavras.length <= 3, pareceCodigo: palavras.some((w) => /^\d{6}$/.test(w)) };
}
