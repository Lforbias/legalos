import type { Metadata } from "next";
import { Fragment } from "react";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/form";
import { db } from "@/lib/db/client";
import { formatYmd, isYmd, todayYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { CategoryMapRow, LedgerAccountForm } from "@/modules/finance/books-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ScreenExport } from "@/modules/export/screen-export";
import { can } from "@/server/context";
import { listCategories } from "@/server/services/finance.service";
import { balanceSheet, incomeCashCheck, incomeStatement, ledgerStatement, listLedgerAccounts, profitability, trialBalance } from "@/server/services/ledger.service";
import { requireTenant } from "@/server/session";
import { LEDGER_TYPE_LABEL } from "@/modules/finance/books-schemas";

export const metadata: Metadata = { title: "Contabilidade" };

const VIEWS = [["balancete", "Balancete"], ["dre", "DRE"], ["balanco", "Balanço"], ["rentabilidade", "Rentabilidade"], ["razao", "Razão"], ["plano", "Plano de contas"]] as const;
type View = (typeof VIEWS)[number][0];

/** "2026-12" → "dez/26" (mesmo formato da Visão geral). */
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;

/** Saldo D−C com a letra: positivo = devedor (D), negativo = credor (C). */
const dc = (v: string) => (Number(v) === 0 ? "—" : `${formatMoneyBR(String(Math.abs(Number(v)).toFixed(2)))} ${Number(v) > 0 ? "D" : "C"}`);

export default async function AccountingPage({ searchParams }: { searchParams: Promise<{ v?: string; de?: string; ate?: string; conta?: string; por?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const view: View = VIEWS.find(([k]) => k === sp.v)?.[0] ?? "balancete";
  const today = todayYmd(ctx.timezone);
  const from = sp.de && isYmd(sp.de) ? sp.de : `${today.slice(0, 7)}-01`;
  const to = sp.ate && isYmd(sp.ate) && sp.ate >= from ? sp.ate : today;
  const canManage = can(ctx, "finance:manage");
  const q = (o: Record<string, string>) => `/financeiro/contabil?${new URLSearchParams({ v: view, de: from, ate: to, ...o }).toString()}`;

  const data = {
    tb: view === "balancete" ? await trialBalance(ctx, { from, to }) : null,
    dre: view === "dre" ? await incomeStatement(ctx, { from, to }) : null,
    cash: view === "dre" ? await incomeCashCheck(ctx, { from, to }) : null,
    bs: view === "balanco" ? await balanceSheet(ctx, to) : null,
    prof: view === "rentabilidade" ? await profitability(ctx, { from, to, by: sp.por === "centro" ? "costCenter" : "client" }) : null,
    accounts: view === "plano" || view === "razao" ? await listLedgerAccounts(ctx) : null,
  };
  const chosen = view === "razao" && sp.conta && data.accounts?.some((a) => a.id === sp.conta) ? await ledgerStatement(ctx, sp.conta, { from, to }) : null;
  const categories = view === "plano" ? await listCategories(ctx) : [];
  const catRows = view === "plano" ? await db.financeCategory.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, active: true }, select: { id: true, ledgerAccountId: true } }) : [];
  const mapOf = new Map(catRows.map((c) => [c.id, c.ledgerAccountId]));
  const postable = (data.accounts ?? []).filter((a) => a.active && !a.synthetic && !a.thirdParty && (a.type === "REVENUE" || a.type === "EXPENSE"));

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title="Contabilidade" description="Razão de partida dobrada gerado automaticamente a partir dos lançamentos e baixas, por competência. Dinheiro de terceiros fica fora do resultado." actions={view !== "plano" && (view !== "razao" || chosen) ? <ScreenExport params={{ tela: view, de: from, ate: to, ...(sp.conta ? { conta: sp.conta } : {}), ...(sp.por ? { por: sp.por } : {}) }} /> : undefined} />
      <FinanceNav current="contabil" />
      <nav aria-label="Relatórios" className="flex flex-wrap gap-1.5">
        {VIEWS.map(([k, l]) => <Link key={k} href={q({ v: k })} className={`rounded-full border px-3 py-1 text-sm ${k === view ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg"}`}>{l}</Link>)}
      </nav>
      {view !== "plano" ? (
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="v" value={view} />
          {sp.conta ? <input type="hidden" name="conta" value={sp.conta} /> : null}
          {sp.por ? <input type="hidden" name="por" value={sp.por} /> : null}
          <label className="space-y-1 text-sm"><span className="block text-xs text-muted">{view === "balanco" ? "Posição em" : "De"}</span>{view === "balanco" ? <Input type="date" name="ate" defaultValue={to} className="w-auto" /> : <Input type="date" name="de" defaultValue={from} className="w-auto" />}</label>
          {view !== "balanco" ? <label className="space-y-1 text-sm"><span className="block text-xs text-muted">Até</span><Input type="date" name="ate" defaultValue={to} className="w-auto" /></label> : null}
          <Button type="submit" size="sm" variant="secondary">Filtrar</Button>
        </form>
      ) : null}

      {data.tb ? (
        <Card>
          <CardHeader title="Balancete" description={`${formatYmd(from)} a ${formatYmd(to)} — saldo anterior, movimento do período e saldo final (D = devedor, C = credor).`} action={<Badge tone={data.tb.balanced ? "success" : "danger"}>{data.tb.balanced ? "Débitos = créditos" : "Não fecha"}</Badge>} />
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm tabular-nums">
              <thead className="text-right text-xs text-muted"><tr><th className="px-4 py-2 text-left">Conta</th><th className="px-3 py-2">Saldo anterior</th><th className="px-3 py-2">Débitos</th><th className="px-3 py-2">Créditos</th><th className="px-4 py-2">Saldo final</th></tr></thead>
              <tbody className="divide-y divide-border">
                {data.tb.rows.length === 0 ? <tr><td colSpan={5} className="p-6 text-center text-muted">Sem movimento no período.</td></tr> : null}
                {data.tb.rows.map((r) => (
                  <tr key={r.id} className={`text-right ${r.synthetic ? "bg-surface-2/60 font-semibold" : ""}`}>
                    <td className="px-4 py-1.5 text-left" style={{ paddingLeft: `${(r.level - 1) * 14 + 16}px` }}>{r.code} {r.name}{r.thirdParty ? <Badge tone="warning" className="ml-2">terceiros</Badge> : null}</td>
                    <td className="px-3 py-1.5">{dc(r.opening)}</td><td className="px-3 py-1.5">{formatMoneyBR(r.debit)}</td><td className="px-3 py-1.5">{formatMoneyBR(r.credit)}</td><td className="px-4 py-1.5">{dc(r.closing)}</td>
                  </tr>
                ))}
                <tr className="text-right font-semibold"><td className="px-4 py-2 text-left">Total do período</td><td /><td className="px-3 py-2">{formatMoneyBR(data.tb.totalDebit)}</td><td className="px-3 py-2">{formatMoneyBR(data.tb.totalCredit)}</td><td /></tr>
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {data.dre && data.cash && data.cash.received !== data.dre.totalRevenue ? (
        <Alert tone="warning">
          Este resultado não é dinheiro em caixa: recebido de verdade no período, {formatMoneyBR(data.cash.received)}; receita lançada, {formatMoneyBR(data.dre.totalRevenue)}.
          {Number(data.cash.dueLater) > 0 ? ` Dela, ${formatMoneyBR(data.cash.dueLater)} são parcelas que só vencem depois de ${formatYmd(to)}.` : ""}
        </Alert>
      ) : null}
      {data.dre ? (
        <Card>
          <CardHeader title="DRE — demonstração do resultado" description="Por competência: receita no mês da emissão, despesa no mês do lançamento. Não inclui dinheiro de terceiros." action={data.dre.margin !== null ? <Badge tone={data.dre.margin >= 0 ? "success" : "danger"}>Margem {data.dre.margin.toFixed(1).replace(".", ",")}%</Badge> : undefined} />
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm tabular-nums">
              <thead className="text-right text-xs text-muted"><tr><th className="px-4 py-2 text-left">Conta</th>{data.dre.months.map((m) => <th key={m} className="px-3 py-2">{monthLabel(m)}</th>)}<th className="px-4 py-2">Total</th></tr></thead>
              <tbody className="divide-y divide-border">
                {[["Receitas", data.dre.revenue, data.dre.totalRevenue], ["Despesas", data.dre.expense, data.dre.totalExpense]].map(([title, lines, total]) => (
                  <Fragment key={String(title)}>
                    <tr className="bg-surface-2/60 font-semibold"><td className="px-4 py-1.5" colSpan={data.dre!.months.length + 1}>{String(title)}</td><td className="px-4 py-1.5 text-right">{formatMoneyBR(String(total))}</td></tr>
                    {(lines as typeof data.dre.revenue).map((l) => (
                      <tr key={l.code} className="text-right"><td className="px-4 py-1.5 pl-8 text-left">{l.code} {l.name}</td>{data.dre!.months.map((m) => <td key={m} className="px-3 py-1.5">{formatMoneyBR(l.months[m])}</td>)}<td className="px-4 py-1.5">{formatMoneyBR(l.total)}</td></tr>
                    ))}
                  </Fragment>
                ))}
                <tr className="text-right font-semibold"><td className="px-4 py-2 text-left">Resultado</td>{data.dre.byMonth.map((m) => <td key={m.month} className="px-3 py-2">{formatMoneyBR(m.result)}</td>)}<td className="px-4 py-2">{formatMoneyBR(data.dre.result)}</td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {data.bs ? (
        <Card>
          <CardHeader title={`Balanço patrimonial em ${formatYmd(to)}`} action={<Badge tone={data.bs.balanced ? "success" : "danger"}>{data.bs.balanced ? "Ativo = Passivo + PL" : "Não fecha"}</Badge>} />
          <div className="grid gap-px bg-border md:grid-cols-2">
            <div className="bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold">Ativo — {formatMoneyBR(data.bs.totalAssets)}</h3>
              <ul className="space-y-1 text-sm">{data.bs.assets.map((a) => <li key={a.code} className="flex justify-between gap-3"><span>{a.code} {a.name}{a.thirdParty ? <Badge tone="warning" className="ml-2">terceiros</Badge> : null}</span><span className="tabular-nums">{formatMoneyBR(a.balance)}</span></li>)}</ul>
            </div>
            <div className="bg-surface p-5">
              <h3 className="mb-2 text-sm font-semibold">Passivo — {formatMoneyBR(data.bs.totalLiabilities)}</h3>
              <ul className="space-y-1 text-sm">{data.bs.liabilities.map((a) => <li key={a.code} className="flex justify-between gap-3"><span>{a.code} {a.name}{a.thirdParty ? <Badge tone="warning" className="ml-2">terceiros</Badge> : null}</span><span className="tabular-nums">{formatMoneyBR(a.balance)}</span></li>)}</ul>
              <h3 className="mb-2 mt-5 text-sm font-semibold">Patrimônio líquido — {formatMoneyBR(data.bs.totalEquity)}</h3>
              <ul className="space-y-1 text-sm">{data.bs.equity.map((a) => <li key={a.code} className="flex justify-between gap-3"><span>{a.code} {a.name}</span><span className="tabular-nums">{formatMoneyBR(a.balance)}</span></li>)}<li className="flex justify-between gap-3"><span>Resultado acumulado (não encerrado)</span><span className="tabular-nums">{formatMoneyBR(data.bs.accumulatedResult)}</span></li></ul>
            </div>
          </div>
        </Card>
      ) : null}

      {data.prof ? (
        <Card>
          <CardHeader title="Rentabilidade" description="Receita menos as despesas ligadas, por competência." action={<div className="flex gap-3 text-sm"><Link className={sp.por !== "centro" ? "font-medium underline" : "text-muted"} href={q({ por: "cliente" })}>Por cliente</Link><Link className={sp.por === "centro" ? "font-medium underline" : "text-muted"} href={q({ por: "centro" })}>Por centro de custo</Link></div>} />
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm tabular-nums">
              <thead className="text-right text-xs text-muted"><tr><th className="px-4 py-2 text-left">{sp.por === "centro" ? "Centro de custo" : "Cliente"}</th><th className="px-3 py-2">Receita</th><th className="px-3 py-2">Despesa</th><th className="px-3 py-2">Resultado</th><th className="px-4 py-2">Margem</th></tr></thead>
              <tbody className="divide-y divide-border">
                {data.prof.length === 0 ? <tr><td colSpan={5} className="p-6 text-center text-muted">Sem movimento no período.</td></tr> : null}
                {data.prof.map((r) => <tr key={r.id ?? "x"} className="text-right"><td className="px-4 py-1.5 text-left">{r.name}</td><td className="px-3 py-1.5">{formatMoneyBR(r.revenue)}</td><td className="px-3 py-1.5">{formatMoneyBR(r.expense)}</td><td className={`px-3 py-1.5 font-medium ${Number(r.result) < 0 ? "text-danger" : ""}`}>{formatMoneyBR(r.result)}</td><td className="px-4 py-1.5">{r.margin === null ? "—" : `${r.margin.toFixed(1).replace(".", ",")}%`}</td></tr>)}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {view === "razao" ? (
        <Card>
          <CardHeader title="Razão" description="Escolha a conta para ver cada movimento com o saldo corrido." />
          <CardBody className="space-y-3">
            <form method="get" className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="v" value="razao" /><input type="hidden" name="de" value={from} /><input type="hidden" name="ate" value={to} />
              <select name="conta" defaultValue={sp.conta ?? ""} aria-label="Conta" className="h-10 rounded-lg border border-border bg-bg/45 px-3 text-sm">
                <option value="">Escolha a conta…</option>
                {(data.accounts ?? []).filter((a) => !a.synthetic).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </select>
              <Button type="submit" size="sm" variant="secondary">Filtrar</Button>
            </form>
            {chosen ? (
              <div className="overflow-x-auto">
                {chosen.truncated ? <Alert tone="warning">Mostrando os primeiros 2.000 movimentos. Reduza o período.</Alert> : null}
                <table className="mt-2 w-full whitespace-nowrap text-sm tabular-nums">
                  <thead className="text-right text-xs text-muted"><tr><th className="px-3 py-2 text-left">Data</th><th className="px-3 py-2 text-left">Histórico</th><th className="px-3 py-2">Débito</th><th className="px-3 py-2">Crédito</th><th className="px-3 py-2">Saldo</th></tr></thead>
                  <tbody className="divide-y divide-border">
                    <tr className="text-right text-muted"><td className="px-3 py-1.5 text-left" colSpan={4}>Saldo anterior</td><td className="px-3 py-1.5">{formatMoneyBR(chosen.opening)}</td></tr>
                    {chosen.lines.map((l) => <tr key={l.id} className="text-right"><td className="px-3 py-1.5 text-left">{formatYmd(l.date)}</td><td className="px-3 py-1.5 text-left">{l.description}</td><td className="px-3 py-1.5">{Number(l.debit) ? formatMoneyBR(l.debit) : ""}</td><td className="px-3 py-1.5">{Number(l.credit) ? formatMoneyBR(l.credit) : ""}</td><td className="px-3 py-1.5">{formatMoneyBR(l.balance)}</td></tr>)}
                    <tr className="text-right font-semibold"><td className="px-3 py-2 text-left" colSpan={4}>Saldo final — {chosen.account.code} {chosen.account.name}</td><td className="px-3 py-2">{formatMoneyBR(chosen.closing)}</td></tr>
                  </tbody>
                </table>
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {view === "plano" ? (
        <>
          <Card>
            <CardHeader title="Plano de contas" description="Modelo para escritório de advocacia. As contas do modelo não podem ser desativadas; crie subcontas conforme precisar." />
            <ul className="divide-y divide-border">
              {(data.accounts ?? []).map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-5 py-2 text-sm" style={{ paddingLeft: `${(a.code.split(".").length - 1) * 14 + 20}px` }}>
                  <span className={a.synthetic ? "font-semibold" : ""}>{a.code} {a.name}</span>
                  <span className="flex items-center gap-2">{a.thirdParty ? <Badge tone="warning">terceiros</Badge> : null}<Badge>{LEDGER_TYPE_LABEL[a.type]}</Badge></span>
                </li>
              ))}
            </ul>
            {canManage ? <LedgerAccountForm /> : null}
          </Card>
          <Card>
            <CardHeader title="Categorias × contas contábeis" description="Cada categoria do financeiro cai em uma conta de receita ou despesa. Em “Automático”, o sistema escolhe pelo nome (aluguel, software, custas…)." />
            {categories.length ? (
              <ul className="divide-y divide-border">
                {categories.map((c) => <CategoryMapRow key={c.id} categoryId={c.id} name={c.name} ledgerAccountId={mapOf.get(c.id) ?? null} canManage={canManage} options={postable.map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))} />)}
              </ul>
            ) : <CardBody><p className="text-sm text-muted">Nenhuma categoria cadastrada.</p></CardBody>}
          </Card>
        </>
      ) : null}
    </div>
  );
}
