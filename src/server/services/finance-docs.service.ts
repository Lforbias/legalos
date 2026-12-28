import { db } from "@/lib/db/client";
import { dateToYmd, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { moneyInWords } from "@/lib/format/extenso";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { CsvCell } from "@/lib/reports/csv";
import { renderLetterPdf, type PdfBlock } from "@/lib/reports/letter-pdf";
import { formatDocument } from "@/lib/validation/br-documents";
import { formatMoneyBR } from "@/lib/validation/money";
import { can, type TenantContext } from "@/server/context";
import { listFeeBoard } from "./case-extras.service";
import { recordExport } from "./export.service";
import { annualCashflow } from "./finance-report.service";
import { getEntry } from "./finance.service";
import { balanceSheet, incomeStatement, ledgerStatement, profitability, thirdPartyOverview, thirdPartyStatement, trialBalance } from "./ledger.service";
import { resolveLetterhead } from "./letterhead.service";

/** Documentos e planilhas das telas do Financeiro: recibo, extrato do cliente e "Exportar Excel". Permissão conferida em cada leitura. */

async function office(ctx: TenantContext) {
  const [org, letterhead] = await Promise.all([
    db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true, legalName: true, document: true } }),
    resolveLetterhead(ctx),
  ]);
  return { name: org.legalName || org.name, document: org.document, letterhead };
}

/** Recibo de uma baixa (recebimento) que não foi estornada. */
export async function paymentReceiptPdf(ctx: TenantContext, entryId: string, paymentId: string) {
  const data = await getEntry(ctx, entryId); // já nega processo sigiloso e outro escritório
  const { entry, client, caseTitle } = data;
  const payment = entry.payments.find((p) => p.id === paymentId);
  if (!payment || entry.kind !== "RECEIVABLE") throw new NotFoundError("Recebimento não encontrado.");
  if (payment.reversedAt) throw new ValidationError("Este recebimento foi estornado: não há recibo.");
  const payer = client?.name ?? entry.counterparty?.trim();
  if (!payer) throw new ValidationError("Informe o cliente ou o pagador no lançamento antes de gerar o recibo.");
  const [o, doc, kase] = await Promise.all([
    office(ctx),
    client && can(ctx, "clients:read") ? db.client.findFirst({ where: { id: client.id, organizationId: ctx.organizationId }, select: { type: true, document: true } }) : null,
    entry.caseId && caseTitle ? db.case.findFirst({ where: { id: entry.caseId, organizationId: ctx.organizationId }, select: { number: true } }) : null,
  ]);
  const amount = payment.amount.toString();
  const paidOn = formatYmd(dateToYmd(payment.paidOn));
  const installment = entry.installmentTotal && entry.installmentTotal > 1 ? ` (parcela ${entry.installmentNo}/${entry.installmentTotal})` : "";
  const blocks: PdfBlock[] = [
    { text: formatMoneyBR(amount), bold: true, size: 14, center: true },
    { text: `Recebemos de ${payer}${doc?.document ? ` (${formatDocument(doc.type, doc.document)})` : ""} a quantia de ${formatMoneyBR(amount)} (${moneyInWords(amount)}), referente a: ${entry.description}${installment}.`, size: 11 },
    ...(caseTitle ? [{ text: `Processo: ${kase?.number ? `${kase.number} — ` : ""}${caseTitle}` }] : []),
    { text: `Data do recebimento: ${paidOn}${payment.method ? ` · Forma: ${payment.method}` : ""}` },
    { text: `Emitido em ${formatYmd(todayYmd(ctx.timezone))}.` },
    { signature: `${o.name}${o.document ? ` · ${o.document}` : ""}` },
  ];
  const bytes = await renderLetterPdf({ title: "Recibo", officeName: o.name, letterhead: o.letterhead, blocks });
  await recordExport(ctx, "recibo", 1, "pdf");
  return { bytes, name: `recibo-${dateToYmd(payment.paidOn)}-${paymentId.slice(0, 8)}.pdf` };
}

/** Extrato do dinheiro de um cliente (prestação de contas). */
export async function clientStatementPdf(ctx: TenantContext, clientId: string, period: { from?: string | null; to?: string | null }) {
  const s = await thirdPartyStatement(ctx, clientId, period);
  const o = await office(ctx);
  const money = (v: string) => (v === "0.00" ? "—" : formatMoneyBR(v));
  const blocks: PdfBlock[] = [
    { text: `Cliente: ${s.clientName}`, bold: true },
    { text: `Período: ${s.from ? `${formatYmd(s.from)} a ` : "até "}${formatYmd(s.to)} · emitido em ${formatYmd(todayYmd(ctx.timezone))}` },
    { columns: ["Data", "Histórico", "Entrada", "Saída", "Saldo"], rows: [["", "Saldo anterior", "—", "—", formatMoneyBR(s.opening)], ...s.lines.map((l) => [formatYmd(l.date), l.description, money(l.inflow), money(l.outflow), formatMoneyBR(l.balance)])] },
    { text: `Entradas: ${formatMoneyBR(s.inflow)} · Saídas: ${formatMoneyBR(s.outflow)} · Saldo: ${formatMoneyBR(s.balance)}`, bold: true },
    { signature: o.name },
  ];
  const bytes = await renderLetterPdf({ title: "Extrato de valores do cliente", officeName: o.name, letterhead: o.letterhead, blocks });
  await recordExport(ctx, "extrato_cliente", s.lines.length, "pdf");
  return { bytes, name: `extrato-${s.to}-${clientId.slice(0, 8)}.pdf` };
}

export const SCREENS = ["terceiros", "anual", "honorarios", "balancete", "dre", "balanco", "rentabilidade", "razao"] as const;
export type Screen = (typeof SCREENS)[number];
export type ScreenParams = { from: string; to: string; year: number; q: string; account: string; by: "client" | "costCenter" };

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const n = (v: string) => Number(v);

/** A mesma tabela que a tela mostra, para o Excel. Os cabeçalhos de dinheiro começam com "Valor", "Saldo", "Total"… (duas casas). */
export async function screenTable(ctx: TenantContext, screen: Screen, p: ScreenParams): Promise<{ label: string; headers: string[]; rows: CsvCell[][] }> {
  if (screen === "terceiros") {
    const ov = await thirdPartyOverview(ctx);
    return { label: "Dinheiro de terceiros", headers: ["Cliente", "Saldo", "Último movimento"], rows: ov.clients.map((c) => [c.name, n(c.balance), c.last ?? ""]) };
  }
  if (screen === "anual") {
    const f = await annualCashflow(ctx, p.year);
    const rows: CsvCell[][] = [];
    for (const [kind, block] of [["A receber", f.receivable], ["A pagar", f.payable]] as const) {
      for (const l of block.lines) rows.push([kind, l.name, "Realizado", ...l.realized.map(n), n(l.realizedTotal)], [kind, l.name, "Previsto", ...l.expected.map(n), n(l.expectedTotal)]);
    }
    return { label: `Fluxo ${p.year}`, headers: ["Tipo", "Categoria", "Situação", ...MONTHS.map((m) => `Valor ${m}`), "Total"], rows };
  }
  if (screen === "honorarios") {
    const rows: CsvCell[][] = [];
    for (let page = 1; page <= 100; page++) {
      const data = await listFeeBoard(ctx, { q: p.q, page });
      for (const c of data.cases) {
        const head = [c.title, c.number ?? "", c.clients.join("; ")];
        for (const f of c.fees) rows.push([...head, "Honorário contratado", f.description, f.amount ? n(f.amount) : null, f.percent ? `${f.percent}%` : "", ""]);
        for (const e of c.receivables) rows.push([...head, "A receber (em aberto)", e.description, n(e.amount.toString()), "", dateToYmd(e.dueDate)]);
      }
      if (page * data.pageSize >= data.total) break;
    }
    return { label: "Honorários", headers: ["Processo", "Número", "Cliente(s)", "Tipo", "Descrição", "Valor", "Percentual", "Vencimento"], rows };
  }
  const range = { from: p.from, to: p.to };
  if (screen === "balancete") {
    const tb = await trialBalance(ctx, range);
    return { label: "Balancete", headers: ["Conta", "Nome", "Saldo anterior (D-C)", "Débitos", "Créditos", "Saldo final (D-C)"], rows: tb.rows.map((r) => [r.code, r.name, n(r.opening), n(r.debit), n(r.credit), n(r.closing)]) };
  }
  if (screen === "dre") {
    const d = await incomeStatement(ctx, range);
    const line = (group: string) => (l: (typeof d.revenue)[number]) => [group, l.code, l.name, ...d.months.map((m) => n(l.months[m] ?? "0")), n(l.total)];
    return {
      label: "DRE",
      headers: ["Grupo", "Conta", "Nome", ...d.months.map((m) => `Valor ${MONTHS[n(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`), "Total"],
      rows: [...d.revenue.map(line("Receita")), ...d.expense.map(line("Despesa")), ["Resultado", "", "", ...d.byMonth.map((m) => n(m.result)), n(d.result)]],
    };
  }
  if (screen === "balanco") {
    const b = await balanceSheet(ctx, p.to);
    const line = (group: string) => (a: { code: string; name: string; balance: string }) => [group, a.code, a.name, n(a.balance)];
    return { label: "Balanço", headers: ["Grupo", "Conta", "Nome", "Saldo"], rows: [...b.assets.map(line("Ativo")), ...b.liabilities.map(line("Passivo")), ...b.equity.map(line("Patrimônio líquido")), ["Patrimônio líquido", "", "Resultado acumulado (não encerrado)", n(b.accumulatedResult)]] };
  }
  if (screen === "rentabilidade") {
    const rows = await profitability(ctx, { ...range, by: p.by });
    return { label: "Rentabilidade", headers: [p.by === "costCenter" ? "Centro de custo" : "Cliente", "Receita", "Despesa", "Resultado", "Margem (%)"], rows: rows.map((r) => [r.name, n(r.revenue), n(r.expense), n(r.result), r.margin]) };
  }
  const s = await ledgerStatement(ctx, p.account, range);
  return { label: "Razão", headers: ["Data", "Histórico", "Débito", "Crédito", "Saldo"], rows: [["", "Saldo anterior", null, null, n(s.opening)], ...s.lines.map((l) => [l.date, l.description, n(l.debit), n(l.credit), n(l.balance)])] };
}
