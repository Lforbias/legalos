import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ScreenExport } from "@/modules/export/screen-export";
import { can } from "@/server/context";
import { annualCashflow, dayBalance } from "@/server/services/finance-report.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Fluxo anual" };

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

type Block = { lines: { name: string; realized: string[]; expected: string[]; realizedTotal: string; expectedTotal: string }[]; realized: string[]; expected: string[]; realizedTotal: string; expectedTotal: string };

// o "R$" fica no título: dentro das células quebrava o número em telas menores
const amount = (v: string) => formatMoneyBR(v).replace("R$ ", "");
const EXPECTED = "italic text-warning";

function Legend() {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2 text-xs">
      <span><span className="font-medium">Recebido ou pago</span> (linha de cima: baixas)</span>
      <span className={EXPECTED}>Previsto (linha de baixo: em aberto, por vencimento)</span>
    </p>
  );
}

function Table({ title, block }: { title: string; block: Block }) {
  return (
    <Card className="mt-4">
      <CardHeader title={title} description="Valores em reais (R$), por categoria e mês." />
      <Legend />
      <div className="overflow-x-auto">
        <table className="w-full text-xs tabular-nums [&_td>div]:whitespace-nowrap">
          <thead className="text-left text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Categoria</th>
              {MONTHS.map((m) => <th key={m} className="px-1.5 py-2 text-right font-medium">{m}</th>)}
              <th className="sticky right-0 bg-surface px-3 py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {block.lines.length === 0 ? <tr><td colSpan={14} className="p-6 text-center text-sm text-muted">Sem movimentação neste ano.</td></tr> : null}
            {block.lines.map((l) => (
              <tr key={l.name}>
                <td className="px-3 py-1.5 align-top">{l.name}</td>
                {l.realized.map((v, i) => (
                  <td key={i} className="px-1.5 py-1.5 text-right align-top">
                    <div>{v === "0.00" ? "—" : amount(v)}</div>
                    <div className={EXPECTED}>{l.expected[i] === "0.00" ? "" : amount(l.expected[i]!)}</div>
                  </td>
                ))}
                <td className="sticky right-0 bg-surface px-3 py-1.5 text-right align-top font-medium">
                  <div>{amount(l.realizedTotal)}</div>
                  <div className={`font-normal ${EXPECTED}`}>{amount(l.expectedTotal)}</div>
                </td>
              </tr>
            ))}
            <tr className="font-medium">
              <td className="px-3 py-1.5 align-top">Total</td>
              {block.realized.map((v, i) => (
                <td key={i} className="px-1.5 py-1.5 text-right align-top">
                  <div>{amount(v)}</div>
                  <div className={`font-normal ${EXPECTED}`}>{amount(block.expected[i]!)}</div>
                </td>
              ))}
              <td className="sticky right-0 bg-surface px-3 py-1.5 text-right align-top">
                <div>{amount(block.realizedTotal)}</div>
                <div className={`font-normal ${EXPECTED}`}>{amount(block.expectedTotal)}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default async function AnnualPage({ searchParams }: { searchParams: Promise<{ ano?: string; dia?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const thisYear = Number(todayYmd(ctx.timezone).slice(0, 4));
  const year = /^\d{4}$/.test(sp.ano ?? "") ? Number(sp.ano) : thisYear;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(sp.dia ?? "") ? sp.dia : undefined;
  const [flow, today] = await Promise.all([annualCashflow(ctx, year), dayBalance(ctx, day)]);
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Fluxo de caixa anual" description="Realizado e previsto por categoria, mês a mês, e o saldo de cada conta no dia." actions={<ScreenExport params={{ tela: "anual", ano: String(year) }} />} />
      <FinanceNav current="anual" />
      <div className="mb-3 flex items-center gap-3 text-sm">
        <Link className="text-primary-text hover:underline" href={`/financeiro/anual?ano=${year - 1}`}>← {year - 1}</Link>
        <strong>{year}</strong>
        <Link className="text-primary-text hover:underline" href={`/financeiro/anual?ano=${year + 1}`}>{year + 1} →</Link>
      </div>

      <Card>
        <CardHeader title={`Saldo do dia — ${formatYmd(today.date)}`} description="Saldo ao fim do dia, o que entrou e saiu, e o que vence no dia." />
        <CardBody>
          <form className="mb-3 flex items-center gap-2 text-sm" action="/financeiro/anual">
            <input type="hidden" name="ano" value={year} />
            <label htmlFor="dia" className="text-muted">Ver outro dia</label>
            <input id="dia" name="dia" type="date" defaultValue={today.date} className="rounded-md border border-border bg-surface px-2 py-1" />
            <button className="rounded-md border border-border px-2 py-1 hover:bg-surface-2">Ver</button>
          </form>
          <ul className="divide-y divide-border text-sm">
            {today.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2">
                <span>{a.name}</span>
                <span className="ml-auto flex flex-wrap items-baseline justify-end gap-x-3 tabular-nums"><span className="text-xs text-muted">+{formatMoneyBR(a.inflow)} / −{formatMoneyBR(a.outflow)}</span><strong className="whitespace-nowrap">{formatMoneyBR(a.balance)}</strong></span>
              </li>
            ))}
            <li className="flex items-center justify-between gap-2 py-2 font-medium"><span>Total das contas</span><span className="tabular-nums" data-testid="day-total">{formatMoneyBR(today.totalBalance)}</span></li>
          </ul>
          <p className="mt-3 text-xs text-muted">Vence no dia: a receber {formatMoneyBR(today.dueReceivable.total)} ({today.dueReceivable.count}) · a pagar {formatMoneyBR(today.duePayable.total)} ({today.duePayable.count})</p>
        </CardBody>
      </Card>

      <Table title="A receber" block={flow.receivable} />
      <Table title="A pagar" block={flow.payable} />

      <Card className="mt-4">
        <CardHeader title="Saldo previsto e realizado por mês (receber − pagar)" description="Valores em reais (R$)." />
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums [&_td]:whitespace-nowrap">
            <thead className="text-left text-muted"><tr><th className="px-3 py-2 font-medium" />{MONTHS.map((m) => <th key={m} className="px-1.5 py-2 text-right font-medium">{m}</th>)}</tr></thead>
            <tbody className="divide-y divide-border">
              <tr><td className="px-3 py-1.5">Realizado</td>{flow.netRealized.map((v, i) => <td key={i} className="px-1.5 py-1.5 text-right">{amount(v)}</td>)}</tr>
              <tr className={EXPECTED}><td className="px-3 py-1.5">Previsto</td>{flow.netExpected.map((v, i) => <td key={i} className="px-1.5 py-1.5 text-right">{amount(v)}</td>)}</tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
