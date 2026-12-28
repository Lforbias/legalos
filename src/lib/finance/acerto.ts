import { fromCents } from "@/lib/finance/money";
import { formatMoneyBR } from "@/lib/validation/money";

/** Conta do acerto do alvará, em centavos: valor liberado − honorários − despesas = líquido do cliente. */

export type SettlementExpense = { description: string; amount: string };

/** Percentual do contrato (até 4 casas) sobre uma base em centavos, arredondado no meio centavo para cima. */
export function percentOfCents(base: bigint, percent: string): bigint {
  const [ip, fp = ""] = percent.split(".");
  return (base * (BigInt(ip || "0") * 10000n + BigInt(fp.padEnd(4, "0").slice(0, 4))) + 500000n) / 1000000n;
}

export function settlementNet(gross: bigint, fee: bigint, expenses: bigint[]) {
  const spent = expenses.reduce((a, b) => a + b, 0n);
  return { expenses: spent, net: gross - fee - spent };
}

export const percentLabel = (p: string) => `${p.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "").replace(".", ",")}%`;

/** Mensagem pronta para a pessoa copiar e enviar. Sem chave Pix, dados bancários ou link (golpe do falso advogado). */
export function settlementMessage(s: { clientName: string; officeName: string; gross: string; fee: string; expenses: SettlementExpense[]; net: string; transferredOn?: string | null }) {
  const first = s.clientName.trim().split(/\s+/)[0] ?? "";
  return [
    `Olá, ${first}. Aqui é do escritório ${s.officeName}.`,
    "Segue a conta do valor liberado no seu processo:",
    `Valor liberado: ${formatMoneyBR(s.gross)}`,
    ...(s.fee !== fromCents(0n) ? [`Honorários do escritório: − ${formatMoneyBR(s.fee)}`] : []),
    ...s.expenses.map((e) => `Despesa (${e.description}): − ${formatMoneyBR(e.amount)}`),
    `Valor que é seu: ${formatMoneyBR(s.net)}`,
    ...(s.transferredOn ? [`Repasse registrado em ${s.transferredOn}.`] : []),
    "Qualquer dúvida, fale com a gente.",
  ].join("\n");
}
