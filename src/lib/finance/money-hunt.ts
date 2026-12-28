/**
 * "Dinheiro parado": lê andamentos e publicações de um processo e diz se houve alvará, acordo ou trânsito favorável.
 * O texto do tribunal varia: a leitura é por frase, e frase que pede, nega ou condiciona ("após o trânsito, expeça-se
 * alvará") não conta. É um aviso para uma pessoa conferir, nunca um lançamento automático.
 */

export type Milestone = "alvara" | "acordo" | "transito";
export const MILESTONE_LABEL: Record<Milestone, string> = { alvara: "Alvará / valor liberado", acordo: "Acordo homologado", transito: "Trânsito em julgado" };
export type Signal = { text: string; at: Date };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const PATTERN: Record<Milestone, RegExp> = {
  alvara: /\balvara (de levantamento|eletronico|expedido|de pagamento|liberado)|expedid[oa]s? (o )?alvara|expedicao de alvara|mandado de levantamento|levantamento de (valor(es)?|deposito)|(liberacao|transferencia) de valores/,
  acordo: /homolog\S*( \S+){0,4} (acordo|transacao)|(acordo|transacao)( \S+){0,3} homologad[oa]|(sentenca|decisao) homologatoria de (acordo|transacao)/,
  transito: /transit(o|ado|ou|ada) em julgado/,
};
const DOUBT = /\b(nao|indefiro|indeferid[oa]|deixo de|requer\w*|pedido de|pleite\w*|aguard\w*|apos|antes d[eoa]|ate o|caso |oportunamente|para (fins de )?(analise|apreciacao)|sem (a )?expedicao|cancelad[oa]|soltura|certifique-se)\b/;
const COURT_ALVARA_NOISE = /alvara (de soltura|de funcionamento|judicial - lei)/;

function favorable(texts: string[], ourSide: "PLAINTIFF" | "DEFENDANT" | null): boolean | null {
  const s = texts.find((t) => /(julgad[oa]|julgo) (parcialmente )?(procedente|improcedente)|(procedente|improcedente) (o |os )?pedido/.test(t));
  if (!s) return null;
  return /improcedente/.test(s) ? ourSide === "DEFENDANT" : ourSide !== "DEFENDANT";
}

/** O marco mais adiantado (alvará > acordo > trânsito) com a data mais recente dele, ou null. */
export function findMilestone(signals: Signal[], ourSide: "PLAINTIFF" | "DEFENDANT" | null): { kind: Milestone; at: Date; excerpt: string } | null {
  const sorted = [...signals].sort((a, b) => b.at.getTime() - a.at.getTime());
  const texts = sorted.map((s) => norm(s.text));
  const lost = favorable(texts, ourSide) === false;
  for (const kind of ["alvara", "acordo", "transito"] as const) {
    if (kind === "transito" && lost) continue;
    for (let i = 0; i < sorted.length; i++) {
      const sentence = texts[i]!.split(/[.;\n]+\s|\n/).find((t) => PATTERN[kind].test(t) && !DOUBT.test(t) && !(kind === "alvara" && COURT_ALVARA_NOISE.test(t)));
      if (sentence) return { kind, at: sorted[i]!.at, excerpt: sorted[i]!.text.replace(/\s+/g, " ").trim().slice(0, 160) };
    }
  }
  return null;
}
