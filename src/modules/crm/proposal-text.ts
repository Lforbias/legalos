import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";

/** Texto da proposta como o cliente recebe: o mesmo na tela, no "Copiar" e no PDF. */
export function proposalText(p: { title: string; amount: { toString(): string }; description: string | null; validUntil: Date | null }, leadName: string): string {
  const head = [`Para: ${leadName}`, `Valor: ${formatMoneyBR(p.amount.toString())}`, ...(p.validUntil ? [`Válida até: ${formatYmd(dateToYmd(p.validUntil))}`] : [])];
  return [`# ${p.title}`, head.join("\n"), p.description?.trim() ?? ""].filter(Boolean).join("\n\n");
}
