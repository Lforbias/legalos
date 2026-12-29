import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { CASHFLOW_PAGE_SIZES, cashflowPageSize, monthRange, paginateCashflowRows } from "@/lib/finance/account-cashflow";
import { chargeBadgeLabel, needsChargeSignal } from "@/lib/finance/charge-status";
import { cashflowChargeFilter, cashflowClientOptions, cashflowReconcileFilter, cashflowStatusFilter, cashflowSupplierOptions, filterCashflowRows } from "@/lib/finance/cashflow-filters";
import { cashflowStatusLabel } from "@/lib/finance/cashflow-status";
import { isOverdue } from "@/lib/finance/money";
import { formatMoneyBR } from "@/lib/validation/money";
import { uuidSchema } from "@/lib/validation/common";
import { CashflowPartialAmount, CashflowRowState, CashflowStatusFields } from "@/modules/finance/cashflow-status";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Fluxo de caixa" };

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;

function money(value: string) {
  return value.startsWith("-") ? `−${formatMoneyBR(value.slice(1))}` : formatMoneyBR(value);
}

function pendingParam(value: string | string[] | undefined) {
  if (value == null) return true;
  return (Array.isArray(value) ? value : [value]).includes("1");
}

function statusView(status: string, dueDate: string, today: string, kind: "RECEIVABLE" | "PAYABLE") {
  const overdue = isOverdue(status, dueDate, today);
  return { overdue, label: cashflowStatusLabel(status, kind, overdue) } as const;
}

function Balance({ label, value, id }: { label: string; value: string; id: string }) {
  return (
    <Card>
      <CardBody>
        <p className="text-xs text-muted">{label}</p>
        <p data-testid={id} className={`mt-1 text-xl font-semibold tabular-nums ${value.startsWith("-") ? "text-danger" : ""}`}>{money(value)}</p>
      </CardBody>
    </Card>
  );
}

export default async function CashflowPage({ searchParams }: { searchParams: Promise<{ conta?: string; mes?: string; pendentes?: string | string[]; pagina?: string; tamanho?: string; situacao?: string; conciliacao?: string; cliente?: string; fornecedor?: string; cobranca?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const month = monthRange(sp.mes ?? "") ? sp.mes! : today.slice(0, 7);
  const accountId = sp.conta && uuidSchema.safeParse(sp.conta).success ? sp.conta : "";
  const includePending = pendingParam(sp.pendentes);
  const pageSize = cashflowPageSize(sp.tamanho);
  const statusFilter = cashflowStatusFilter(sp.situacao);
  const reconcileFilter = cashflowReconcileFilter(sp.conciliacao);
  const clientFilter = sp.cliente && uuidSchema.safeParse(sp.cliente).success ? sp.cliente : "";
  const supplierFilter = (sp.fornecedor ?? "").trim().slice(0, 160);
  const chargeFilterValue = cashflowChargeFilter(sp.cobranca);
  const canWrite = can(ctx, "finance:write");
  const canManage = can(ctx, "finance:manage");
  const [accounts, settleAccounts] = await Promise.all([
    listAccounts(ctx, { includeInactive: true }),
    canWrite ? listAccounts(ctx) : Promise.resolve([]),
  ]);
  const flow = accountId ? await accountMonthCashflow(ctx, accountId, month, includePending).catch(() => null) : null;
  const clientOptions = cashflowClientOptions(flow?.rows ?? []);
  const supplierOptions = cashflowSupplierOptions(flow?.rows ?? []);
  const filteredRows = filterCashflowRows(flow?.rows ?? [], { status: statusFilter, reconcile: reconcileFilter, clientId: clientFilter, supplier: supplierFilter, charge: chargeFilterValue }, today);
  const page = paginateCashflowRows(filteredRows, Number.parseInt(sp.pagina ?? "1", 10) || 1, pageSize);
  const settleOpts = settleAccounts.map((a) => ({ id: a.id, name: a.name }));
  const listParams = {
    conta: accountId || undefined,
    mes: month,
    pendentes: includePending ? "1" : "0",
    tamanho: String(pageSize),
    situacao: statusFilter !== "todos" ? statusFilter : undefined,
    conciliacao: reconcileFilter !== "todos" ? reconcileFilter : undefined,
    cliente: clientFilter || undefined,
    fornecedor: supplierFilter || undefined,
    cobranca: chargeFilterValue !== "todas" ? chargeFilterValue : undefined,
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Fluxo de caixa" description="Movimentos de uma conta no mês, pelo vencimento. O projetado considera todos os lançamentos; o real, só o que já foi conciliado." />
      <FinanceNav current="fluxo" />

      <Card className="mb-4">
        <CardHeader title="Consultar" description="Escolha a conta e o mês para carregar o fluxo." />
        <CardBody>
          <form method="get" className="grid gap-3" aria-label="Filtros do fluxo de caixa">
            <input type="hidden" name="tamanho" value={pageSize} />
            <div className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Conta</span>
                <Select name="conta" defaultValue={accountId} required aria-label="Conta">
                  <option value="">Selecione a conta</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? "" : " (inativa)"}</option>)}
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Mês</span>
                <input id="mes" name="mes" type="month" defaultValue={month} required className="h-10 w-full rounded-lg border border-[var(--field-border)] bg-surface px-3.5 text-sm text-fg" aria-label="Mês" />
              </label>
              <Button type="submit">Ver fluxo</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Situação</span>
                <Select name="situacao" defaultValue={statusFilter} aria-label="Situação">
                  <option value="todos">Todos</option>
                  <option value="aberto">Em aberto</option>
                  <option value="vencido">Vencido</option>
                  <option value="parcial">Parcial</option>
                  <option value="pago">Pago/Recebido</option>
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Conciliação</span>
                <Select name="conciliacao" defaultValue={reconcileFilter} aria-label="Conciliação">
                  <option value="todos">Todos</option>
                  <option value="conciliado">Conciliado</option>
                  <option value="nao">Não conciliado</option>
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Cliente</span>
                <Select name="cliente" defaultValue={clientFilter} aria-label="Cliente">
                  <option value="">Todos</option>
                  {clientOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Fornecedor</span>
                <Select name="fornecedor" defaultValue={supplierFilter} aria-label="Fornecedor">
                  <option value="">Todos</option>
                  {supplierOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                </Select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Cobrança</span>
                <Select name="cobranca" defaultValue={chargeFilterValue} aria-label="Cobrança">
                  <option value="todas">Todas</option>
                  <option value="sem">Sem cobrança gerada</option>
                  <option value="gerada">Cobrança gerada</option>
                </Select>
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="hidden" name="pendentes" value="0" />
              <input type="checkbox" name="pendentes" value="1" defaultChecked={includePending} className="h-4 w-4 rounded border-border" />
              Trazer movimentos pendentes de meses anteriores
            </label>
          </form>
          {accounts.length === 0 ? <p className="mt-3 text-sm text-muted">Nenhuma conta cadastrada. <Link className="text-primary-text hover:underline" href="/financeiro/cadastros">Cadastre a primeira</Link>.</p> : null}
        </CardBody>
      </Card>

      {!accountId ? (
        <p className="text-sm text-muted">Selecione a conta e o mês para carregar os movimentos.</p>
      ) : !flow ? (
        <p className="text-sm text-muted">Conta não encontrada.</p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2">
            <Balance id="saldo-inicial-projetado" label="Saldo inicial projetado" value={flow.openingProjected} />
            <Balance id="saldo-inicial-real" label="Saldo inicial real" value={flow.openingReal} />
          </div>

          <Card>
            <CardHeader title={`${flow.account.name} · ${monthLabel(flow.month)}`} description="Ordenado pelo vencimento. A situação de pagamento e a conciliação mudam só pelos destinos permitidos." />
            {flow.rows.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum movimento nesta conta neste mês.</p> : filteredRows.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum movimento com estes filtros.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted">
                    <tr>
                      <th className="px-4 py-2 font-medium">Vencimento</th>
                      <th className="px-2 py-2 font-medium">Movimento</th>
                      <th className="px-2 py-2 font-medium">Situação</th>
                      <th className="px-2 py-2 text-right font-medium">Projetado</th>
                      <th className="px-2 py-2 text-right font-medium">Parcial</th>
                      <th className="px-2 py-2 text-right font-medium">Real</th>
                      <th className="px-2 py-2 text-right font-medium">Saldo projetado acumulado</th>
                      <th className="px-4 py-2 text-right font-medium">Saldo real acumulado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border tabular-nums">
                    {page.items.map((row) => {
                      const view = statusView(row.status, row.dueDate, today, row.kind);
                      const settleAccount = settleOpts.some((a) => a.id === row.accountId) ? row.accountId! : settleOpts.length === 1 ? settleOpts[0]!.id : accountId;
                      return (
                        <CashflowRowState key={row.id} accountId={settleAccount}>
                          <tr>
                            <td className="whitespace-nowrap px-4 py-2">{formatYmd(row.dueDate)}</td>
                            <td className="px-2 py-2">
                              <Link href={`/financeiro/lancamentos/${row.id}`} className={view.overdue ? "font-medium text-danger hover:underline" : "font-medium text-primary-text hover:underline"}>{row.description}</Link>
                              <p className="text-xs text-muted">
                                {row.kind === "RECEIVABLE" ? "A receber" : "A pagar"}
                                {row.clientName ? ` · ${row.clientName}` : ""}
                                {row.priorPending ? " · pendente de mês anterior" : ""}
                                {needsChargeSignal(row.kind, row.status) ? <> · <Badge tone={row.chargeGenerated ? "success" : "warning"}>{chargeBadgeLabel(row.chargeGenerated)}</Badge></> : null}
                              </p>
                            </td>
                            <td className="px-2 py-2">
                              <CashflowStatusFields
                                entryId={row.id}
                                description={row.description}
                                kind={row.kind}
                                status={row.status}
                                currentLabel={view.label}
                                overdue={view.overdue}
                                remaining={row.remaining}
                                reconciled={row.reconciled}
                                hasPayments={row.hasPayments}
                                canWrite={canWrite}
                                canManage={canManage}
                                accounts={settleOpts}
                                accountId={settleAccount}
                              />
                            </td>
                            <td className={`px-2 py-2 text-right ${row.kind === "PAYABLE" ? "text-danger" : ""}`}>{row.kind === "PAYABLE" ? "−" : ""}{formatMoneyBR(row.projectedAmount)}</td>
                            <td className="px-2 py-2 text-right">
                              <CashflowPartialAmount
                                entryId={row.id}
                                description={row.description}
                                status={row.status}
                                kind={row.kind}
                                paidAmount={row.paidAmount}
                                remaining={row.remaining}
                                canWrite={canWrite}
                              />
                            </td>
                            <td className={`px-2 py-2 text-right ${row.kind === "PAYABLE" && row.realAmount !== "0.00" ? "text-danger" : ""}`}>{row.realAmount === "0.00" ? "—" : `${row.kind === "PAYABLE" ? "−" : ""}${formatMoneyBR(row.realAmount)}`}</td>
                            <td className="px-2 py-2 text-right" data-testid={`acc-proj-${row.id}`}>{money(row.projectedAccumulated)}</td>
                            <td className="px-4 py-2 text-right" data-testid={`acc-real-${row.id}`}>{money(row.realAccumulated)}</td>
                          </tr>
                        </CashflowRowState>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {page.total > 0 ? <Pagination basePath="/financeiro/fluxo-de-caixa" noun={["movimento", "movimentos"]} params={listParams} page={page.page} pages={page.pages} total={page.total} pageSize={page.pageSize} pageSizes={CASHFLOW_PAGE_SIZES} /> : null}

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Balance id="saldo-final-projetado" label="Saldo final projetado" value={flow.closingProjected} />
            <Balance id="saldo-final-real" label="Saldo final real" value={flow.closingReal} />
          </div>
          <p className="mt-2 text-xs text-muted">O saldo final projetado soma todos os movimentos do mês. O saldo final real soma só as baixas conciliadas. Pendentes de meses anteriores em aberto entram no projetado; os já baixados e ainda não conciliados aparecem para acompanhamento, sem repetir o valor no saldo.</p>
        </>
      )}
    </div>
  );
}
