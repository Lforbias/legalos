/** Regras puras (sem banco) do assistente de BPO financeiro: aprendizado de padrões, caixa, cobrança e impostos. */
import { normalizeText } from "./chart";

const STOP = new Set([
  "pix", "ted", "doc", "transferencia", "transf", "pagamento", "pagto", "pgto", "recebimento", "receb", "compra", "debito", "credito", "deb", "cred",
  "enviado", "enviada", "recebido", "recebida", "ref", "referente", "para", "por", "com", "dos", "das", "ltda", "epp", "eireli", "cartao", "boleto",
  "bancario", "banco", "conta", "saldo", "lancamento", "online", "app", "internet", "mobile", "cobranca", "tit", "titulo", "fatura", "nf", "nfe",
]);

/** "PIX ENVIADO JOAO SILVA 12/03" → "joao silva". Primeiros termos úteis, sem números nem palavras de banco. Vazio = sem padrão. */
export function patternOf(description: string): string {
  const tokens = normalizeText(description).split(" ").filter((t) => t.length >= 3 && !/\d/.test(t) && !STOP.has(t));
  return tokens.slice(0, 3).join(" ");
}

/** O padrão aparece no texto? (todas as palavras do padrão, em qualquer ordem) */
export function matchesPattern(text: string, pattern: string): boolean {
  if (!pattern) return false;
  const hay = ` ${normalizeText(text)} `;
  return pattern.split(" ").every((w) => hay.includes(` ${w}`) || hay.includes(w));
}

export type Suggestion = { categoryId: string | null; costCenterId: string | null; clientId: string | null; confidence: number; reason: string; source: "RULE" | "HISTORY" | "NAME" | "NONE" };

type RuleRow = { pattern: string; categoryId: string | null; costCenterId: string | null; clientId: string | null; hits: number; source: string };
type HistRow = { text: string; categoryId: string | null; costCenterId: string | null; clientId: string | null };
type CatRow = { id: string; name: string };

/**
 * Sugere categoria/centro de custo/cliente. Ordem de confiança: regra aprendida (ou manual) > histórico parecido > nome da categoria.
 * Confiança é uma estimativa: abaixo de 70 sempre vai para revisão humana.
 */
export function suggestFor(text: string, rules: RuleRow[], history: HistRow[], categories: CatRow[]): Suggestion {
  const rule = rules.filter((r) => matchesPattern(text, r.pattern)).sort((a, b) => b.pattern.length - a.pattern.length || b.hits - a.hits)[0];
  if (rule) {
    return { categoryId: rule.categoryId, costCenterId: rule.costCenterId, clientId: rule.clientId, confidence: rule.source === "MANUAL" ? 95 : Math.min(95, 62 + rule.hits * 8), reason: rule.source === "MANUAL" ? `Regra cadastrada para "${rule.pattern}".` : `Você já classificou "${rule.pattern}" assim ${rule.hits} vez(es).`, source: "RULE" };
  }
  const pat = patternOf(text).split(" ").slice(0, 2).join(" ");
  if (pat) {
    const hits = history.filter((h) => matchesPattern(h.text, pat));
    if (hits.length) {
      const tally = new Map<string, { n: number; h: HistRow }>();
      for (const h of hits) {
        const k = `${h.categoryId ?? ""}|${h.costCenterId ?? ""}|${h.clientId ?? ""}`;
        const cur = tally.get(k);
        tally.set(k, { n: (cur?.n ?? 0) + 1, h });
      }
      const top = [...tally.values()].sort((a, b) => b.n - a.n)[0]!;
      const share = top.n / hits.length;
      if (top.h.categoryId || top.h.clientId || top.h.costCenterId) {
        return { categoryId: top.h.categoryId, costCenterId: top.h.costCenterId, clientId: top.h.clientId, confidence: Math.round(Math.min(85, 35 + 12 * Math.min(top.n, 4) * share)), reason: `${top.n} de ${hits.length} lançamentos parecidos foram classificados assim.`, source: "HISTORY" };
      }
    }
  }
  const norm = ` ${normalizeText(text)} `;
  const named = categories.find((c) => normalizeText(c.name).split(" ").filter((w) => w.length >= 4).some((w) => norm.includes(` ${w}`)));
  if (named) return { categoryId: named.id, costCenterId: null, clientId: null, confidence: 45, reason: `O texto lembra a categoria "${named.name}".`, source: "NAME" };
  return { categoryId: null, costCenterId: null, clientId: null, confidence: 0, reason: "Sem histórico parecido: escolha a categoria e o assistente aprende.", source: "NONE" };
}

// ---------- caixa ----------

export type CashEvent = { date: string; cents: bigint };
export type CashProjection = { minBalance: bigint; minDate: string | null; firstNegative: string | null; endBalance: bigint };

/** Saldo dia a dia: parte do saldo atual e aplica entradas (+) e saídas (−) por data. */
export function projectCash(start: bigint, events: CashEvent[]): CashProjection {
  const sorted = [...events].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let bal = start;
  let min = start;
  let minDate: string | null = null;
  let firstNegative: string | null = start < 0n ? "hoje" : null;
  let i = 0;
  while (i < sorted.length) {
    const day = sorted[i]!.date;
    while (i < sorted.length && sorted[i]!.date === day) bal += sorted[i++]!.cents;
    if (bal < min) { min = bal; minDate = day; }
    if (bal < 0n && !firstNegative) firstNegative = day;
  }
  return { minBalance: min, minDate, firstNegative, endBalance: bal };
}

/** Título em aberto (saldo restante em centavos) para projetar o caixa. */
export type OpenTitle = { payable: boolean; due: string; cents: bigint };

/** Eventos da projeção e o que compõe o número: vencido a pagar sai hoje; vencido a receber fica de fora (e é informado). */
export function openCashEvents(titles: OpenTitle[], today: string) {
  const events: CashEvent[] = [];
  let toReceive = 0n;
  let toPay = 0n;
  let overdueLeftOut = 0n;
  for (const t of titles) {
    if (t.payable) {
      toPay += t.cents;
      events.push({ date: t.due < today ? today : t.due, cents: -t.cents });
    } else if (t.due >= today) {
      toReceive += t.cents;
      events.push({ date: t.due, cents: t.cents });
    } else overdueLeftOut += t.cents;
  }
  return { events, toReceive, toPay, overdueLeftOut };
}

// ---------- duplicidade ----------

export type DupCandidate = { id: string; counterparty: string; description: string; cents: bigint; date: string };
const dayNum = (ymd: string) => Math.floor(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86400000);

/** Pares de lançamentos com mesmo valor e mesma contraparte (ou descrição) com datas próximas. O mais novo é o suspeito. */
export function findDuplicates(list: DupCandidate[], windowDays = 5): { keep: DupCandidate; suspect: DupCandidate }[] {
  const out: { keep: DupCandidate; suspect: DupCandidate }[] = [];
  const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  const used = new Set<string>();
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]!;
      const b = sorted[j]!;
      if (dayNum(b.date) - dayNum(a.date) > windowDays) break;
      if (used.has(b.id) || a.cents !== b.cents) continue;
      const na = normalizeText(a.counterparty || a.description);
      const nb = normalizeText(b.counterparty || b.description);
      if (na && na === nb) { out.push({ keep: a, suspect: b }); used.add(b.id); }
    }
  }
  return out;
}

// ---------- cobrança ----------

export type CollectionInput = { clientName: string; description: string; amount: string; dueDate: string; daysLate: number; officeName: string };
export const brMoney = (v: string) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const brDate = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;

/** Texto de cobrança em três tons, conforme o atraso. É só sugestão: quem envia é uma pessoa. */
export function collectionMessage(i: CollectionInput): { tone: "amigavel" | "firme" | "final"; text: string } {
  const first = i.clientName.trim().split(/\s+/)[0] || "";
  const base = `${i.description} (${brMoney(i.amount)}), com vencimento em ${brDate(i.dueDate)}`;
  if (i.daysLate <= 15) return { tone: "amigavel", text: `Olá, ${first}! Tudo bem? Passando para lembrar do pagamento referente a ${base}. Se já pagou, desconsidere e nos envie o comprovante, por favor. Qualquer dúvida, estamos à disposição. ${i.officeName}` };
  if (i.daysLate <= 45) return { tone: "firme", text: `Olá, ${first}. Identificamos em aberto ${base}, hoje com ${i.daysLate} dias de atraso. Pedimos a regularização ou um contato para combinarmos a melhor forma de pagamento. ${i.officeName}` };
  return { tone: "final", text: `${first}, o pagamento de ${base} segue em aberto há ${i.daysLate} dias. Para evitarmos medidas de cobrança, precisamos da regularização ou de uma proposta de acordo nos próximos dias. Fale conosco. ${i.officeName}` };
}

// ---------- impostos (ESTIMATIVA) ----------

export type TaxLine = { name: string; base: bigint; rateBp: number; amount: bigint };
export type TaxEstimate = { regime: "SIMPLES_IV" | "PRESUMIDO"; lines: TaxLine[]; total: bigint; effectiveBp: number; notes: string[]; dueDay: number };

// Simples Nacional, Anexo IV (serviços de advocacia): faixa até o teto, alíquota nominal em pontos-base, parcela a deduzir em centavos.
const ANEXO_IV: { upTo: bigint; rateBp: number; deduct: bigint }[] = [
  { upTo: 18_000_000n, rateBp: 450, deduct: 0n },
  { upTo: 36_000_000n, rateBp: 900, deduct: 810_000n },
  { upTo: 72_000_000n, rateBp: 1020, deduct: 1_242_000n },
  { upTo: 180_000_000n, rateBp: 1400, deduct: 3_978_000n },
  { upTo: 360_000_000n, rateBp: 2200, deduct: 18_378_000n },
  { upTo: 480_000_000n, rateBp: 3300, deduct: 82_800_000n },
];
const roundDiv = (n: bigint, d: bigint) => (n * 2n + d) / (2n * d);

/**
 * Estimativa do imposto do mês. NÃO substitui o contador: Simples Anexo IV (a contribuição patronal sobre a folha é à parte)
 * e Lucro Presumido com ISS informado. Valores em centavos; taxas em pontos-base (1% = 100).
 */
export function estimateTaxes(i: { regime: "SIMPLES_IV" | "PRESUMIDO"; monthRevenue: bigint; rbt12?: bigint; issBp?: number }): TaxEstimate {
  const rev = i.monthRevenue < 0n ? 0n : i.monthRevenue;
  if (i.regime === "SIMPLES_IV") {
    const rbt = (i.rbt12 ?? 0n) > 0n ? i.rbt12! : rev * 12n;
    if (rbt <= 0n || rev === 0n) return { regime: i.regime, lines: [], total: 0n, effectiveBp: 0, dueDay: 20, notes: ["Sem receita no mês: nada a recolher no DAS."] };
    const f = ANEXO_IV.find((x) => rbt <= x.upTo);
    if (!f) return { regime: i.regime, lines: [], total: 0n, effectiveBp: 0, dueDay: 20, notes: ["Receita acima do limite do Simples Nacional (R$ 4,8 milhões): consulte o contador."] };
    const das = roundDiv(rev * (rbt * BigInt(f.rateBp) - f.deduct * 10000n), rbt * 10000n);
    const amount = das < 0n ? 0n : das;
    return {
      regime: i.regime, lines: [{ name: "DAS (Simples Nacional — Anexo IV)", base: rev, rateBp: Number(rev > 0n ? roundDiv(amount * 10000n, rev) : 0n), amount }], total: amount,
      effectiveBp: Number(roundDiv(amount * 10000n, rev)), dueDay: 20,
      notes: ["Estimativa pelo Anexo IV. A contribuição previdenciária patronal sobre a folha e o pró-labore é recolhida à parte (GPS).", "Vence no dia 20 do mês seguinte. Confirme com o contador."],
    };
  }
  const iss = i.issBp ?? 300;
  const base = roundDiv(rev * 32n, 100n);
  const irpj = roundDiv(base * 15n, 100n);
  const adicional = base > 2_000_000n ? roundDiv((base - 2_000_000n) * 10n, 100n) : 0n; // 10% sobre o que passa de R$ 20 mil/mês de base
  const csll = roundDiv(base * 9n, 100n);
  const pis = roundDiv(rev * 65n, 10000n);
  const cofins = roundDiv(rev * 3n, 100n);
  const issAmt = roundDiv(rev * BigInt(iss), 10000n);
  const lines: TaxLine[] = [
    { name: "IRPJ (15% sobre 32% da receita)", base, rateBp: 1500, amount: irpj },
    { name: "Adicional de IRPJ (10% da base acima de R$ 20 mil/mês)", base: base > 2_000_000n ? base - 2_000_000n : 0n, rateBp: 1000, amount: adicional },
    { name: "CSLL (9% sobre 32% da receita)", base, rateBp: 900, amount: csll },
    { name: "PIS (0,65%)", base: rev, rateBp: 65, amount: pis },
    { name: "COFINS (3%)", base: rev, rateBp: 300, amount: cofins },
    { name: `ISS (${(iss / 100).toFixed(2).replace(".", ",")}%)`, base: rev, rateBp: iss, amount: issAmt },
  ];
  const total = lines.reduce((a, l) => a + l.amount, 0n);
  return { regime: i.regime, lines, total, effectiveBp: rev > 0n ? Number(roundDiv(total * 10000n, rev)) : 0, dueDay: 20, notes: ["IRPJ e CSLL são apurados por trimestre; aqui aparecem rateados no mês.", "Sociedade de advogados pode ter ISS fixo por profissional no município: ajuste a alíquota ou confirme com o contador."] };
}
