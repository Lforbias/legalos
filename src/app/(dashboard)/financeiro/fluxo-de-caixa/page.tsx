import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { MobileFilters } from "@/components/layout/mobile-filters";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants as bv } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { Pagination } from "@/components/ui/pagination";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { CASHFLOW_PAGE_SIZES, cashflowPageSize, monthRange, paginateCashflowRows } from "@/lib/finance/account-cashflow";
import { chargeBadgeLabel, needsChargeSignal } from "@/lib/finance/charge-status";
import { cashflowChargeFilter, cashflowClientOptions, cashflowReconcileFilter, cashflowStatusFilter, cashflowSupplierOptions, filterCashflowRows, onlyCashflowAccount, shiftMonth } from "@/lib/finance/cashflow-filters";
import { cashflowStatusLabel } from "@/lib/finance/cashflow-status";
import { isOverdue } from "@/lib/finance/money";
import { formatMoneyBR } from "@/lib/validation/money";
import { uuidSchema } from "@/lib/validation/common";
import { NotFoundError } from "@/lib/permissions/check";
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

const BASE = "/financeiro/fluxo-de-caixa";

function cashflowHref(params: Record<string, string | undefined>) {
  return `${BASE}?${new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1])))}`;
}

/** Saldo final em destaque e o inicial logo abaixo: o resultado do mês aparece sem rolar a lista. */
function Balance({ title, kind, opening, closing }: { title: string; kind: "projetado" | "real"; opening: string; closing: string }) {
  return (
    <Card>
      <CardBody className="p-3 sm:p-5">
        <p className="text-xs text-muted">{title}</p>
        <p data-testid={`saldo-final-${kind}`} className={`mt-1 break-words text-lg font-semibold tabular-nums sm:text-2xl ${closing.startsWith("-") ? "text-danger" : ""}`}>{money(closing)}</p>
        <p className="mt-1 text-xs text-muted">
          Inicial <span data-testid={`saldo-inicial-${kind}`} className={`tabular-nums ${opening.startsWith("-") ? "text-danger" : ""}`}>{money(opening)}</span>
        </p>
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
  const accountId = sp.conta ? (uuidSchema.safeParse(sp.conta).success ? sp.conta : "") : onlyCashflowAccount(accounts);
  // Só "conta inexistente" vira aviso na tela; qualquer outra falha sobe para a tela de erro.
  const flow = accountId
    ? await accountMonthCashflow(ctx, accountId, month, includePending).catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      })
    : null;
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
  const activeFilters = [listParams.situacao, listParams.conciliacao, listParams.cliente, listParams.fornecedor, listParams.cobranca, includePending ? "" : "0"].filter(Boolean).length;
  const monthHref = (m: string) => cashflowHref({ ...listParams, mes: m });

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Fluxo de caixa" description="Movimentos de uma conta no mês, pelo vencimento. O projetado considera todos os lançamentos; o real, só o que já foi conciliado." />
      <FinanceNav current="fluxo" />

      <Card className="mb-4">
        <CardBody className="p-4">
          {/* a chave refaz os campos quando os atalhos de mês mudam a URL */}
          <form key={JSON.stringify(listParams)} method="get" className="grid gap-3" aria-label="Filtros do fluxo de caixa">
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
                <Input id="mes" name="mes" type="month" defaultValue={month} required aria-label="Mês" />
              </label>
              <Button type="submit">Ver fluxo</Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <MobileFilters activeCount={activeFilters}>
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
                    {clientFilter && !clientOptions.some((c) => c.id === clientFilter) ? <option value={clientFilter}>Cliente sem movimento no mês</option> : null}
                    {clientOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="text-muted">Fornecedor</span>
                  <Select name="fornecedor" defaultValue={supplierFilter} aria-label="Fornecedor">
                    <option value="">Todos</option>
                    {supplierFilter && !supplierOptions.includes(supplierFilter) ? <option value={supplierFilter}>{supplierFilter}</option> : null}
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
                <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-5">
                  <input type="hidden" name="pendentes" value="0" />
                  <input type="checkbox" name="pendentes" value="1" defaultChecked={includePending} className="h-4 w-4 rounded border-border" />
                  Trazer movimentos pendentes de meses anteriores
                </label>
              </MobileFilters>
            </div>
          </form>
          {activeFilters > 0 ? <Link href={cashflowHref({ conta: listParams.conta, mes: month, tamanho: listParams.tamanho })} className={`mt-2 ${bv({ variant: "ghost", size: "sm" })}`}>Limpar filtros</Link> : null}
          {accounts.length === 0 ? <p className="mt-3 text-sm text-muted">Nenhuma conta cadastrada. <Link className="text-primary-text hover:underline" href="/financeiro/cadastros">Cadastre a primeira</Link>.</p> : null}
        </CardBody>
      </Card>

      {!accountId ? (
        <p className="text-sm text-muted">Selecione a conta e o mês para carregar os movimentos.</p>
      ) : !flow ? (
        <p className="text-sm text-muted">Conta não encontrada.</p>
      ) : (
        <>
          <nav aria-label="Trocar de mês" className="mb-3 flex items-center justify-between gap-2">
            <Link href={monthHref(shiftMonth(month, -1))} className={bv({ variant: "secondary", size: "sm" })} aria-label="Mês anterior">
              <ChevronLeft className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Mês anterior</span>
            </Link>
            <p className="min-w-0 text-center text-sm font-medium">
              {monthLabel(month)}
              {month !== today.slice(0, 7) ? <Link href={monthHref(today.slice(0, 7))} className="ml-2 font-normal text-primary-text hover:underline">Mês atual</Link> : null}
            </p>
            <Link href={monthHref(shiftMonth(month, 1))} className={bv({ variant: "secondary", size: "sm" })} aria-label="Próximo mês">
              <span className="hidden sm:inline">Próximo mês</span> <ChevronRight className="h-4 w-4" aria-hidden />
            </Link>
          </nav>

          <div className="mb-4 grid grid-cols-2 gap-3">
            <Balance title="Saldo final projetado" kind="projetado" opening={flow.openingProjected} closing={flow.closingProjected} />
            <Balance title="Saldo final real" kind="real" opening={flow.openingReal} closing={flow.closingReal} />
          </div>

          <Card>
            <CardHeader title={`${flow.account.name} · ${monthLabel(flow.month)}`} description="Ordenado pelo vencimento. A situação de pagamento e a conciliação mudam só pelos destinos permitidos." />
            {flow.rows.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum movimento nesta conta neste mês.</p> : filteredRows.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nenhum movimento com estes filtros.</p> : (
              <div className="overflow-x-auto">
                {/* no celular cada movimento vira um bloco; a mesma marcação atende os dois tamanhos */}
                <table className="block w-full text-sm lg:table">
                  <thead className="hidden text-left text-xs text-muted lg:table-header-group">
                    <tr>
                      <th className="px-4 py-2 font-medium">Vencimento</th>
                      <th className="px-2 py-2 font-medium">Movimento</th>
                      <th className="px-2 py-2 font-medium">Situação</th>
                      <th className="px-2 py-2 text-right font-medium">Projetado</th>
                      <th className="px-2 py-2 text-right font-medium">Parcial</th>
                      <th className="px-2 py-2 text-right font-medium">Real</th>
                      <th className="px-2 py-2 text-right font-medium">Saldo projetado</th>
                      <th className="px-4 py-2 text-right font-medium">Saldo real</th>
                    </tr>
                  </thead>
                  <tbody className="block divide-y divide-border tabular-nums lg:table-row-group">
                    {page.items.map((row) => {
                      const view = statusView(row.status, row.dueDate, today, row.kind);
                      const settleAccount = settleOpts.some((a) => a.id === row.accountId) ? row.accountId! : settleOpts.length === 1 ? settleOpts[0]!.id : accountId;
                      const sign = row.kind === "PAYABLE" ? "−" : "";
                      const tone = row.kind === "PAYABLE" ? "text-danger" : "";
                      return (
                        <CashflowRowState key={row.id} accountId={settleAccount}>
                          <tr className="grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 lg:table-row lg:p-0">
                            <td className="col-span-2 block whitespace-nowrap text-xs text-muted lg:table-cell lg:px-4 lg:py-2 lg:text-sm lg:text-fg">
                              <span className="lg:hidden">Vence </span>{formatYmd(row.dueDate)}
                            </td>
                            <td className="col-span-2 block min-w-0 break-words lg:table-cell lg:px-2 lg:py-2">
                              <Link href={`/financeiro/lancamentos/${row.id}`} className={view.overdue ? "font-medium text-danger hover:underline" : "font-medium text-primary-text hover:underline"}>{row.description}</Link>
                              <p className="text-xs text-muted">
                                {row.kind === "RECEIVABLE" ? "A receber" : "A pagar"}
                                {row.clientName ? ` · ${row.clientName}` : ""}
                                {row.priorPending ? " · pendente de mês anterior" : ""}
                                {needsChargeSignal(row.kind, row.status) || (row.kind === "RECEIVABLE" && row.chargeGenerated) ? <> · <Badge tone={row.chargeGenerated ? "success" : "warning"}>{chargeBadgeLabel(row.chargeGenerated)}</Badge></> : null}
                              </p>
                            </td>
                            <td className="order-last col-span-2 block lg:table-cell lg:px-2 lg:py-2">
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
                            <td className="block whitespace-nowrap lg:table-cell lg:px-2 lg:py-2 lg:text-right">
                              <p className="text-xs text-muted lg:hidden">Projetado</p>
                              <p className={`font-medium ${tone}`}>{sign}{formatMoneyBR(row.projectedAmount)}</p>
                            </td>
                            <td className="block whitespace-nowrap lg:table-cell lg:px-2 lg:py-2 lg:text-right">
                              <p className="text-xs text-muted lg:hidden">Parcial</p>
                              {/* o valor aparece na baixa parcial; o campo, quando se escolhe "parcial" na situação */}
                              <div className={`peer w-28 max-w-full text-sm lg:ml-auto ${row.status === "PARTIAL" && row.paidAmount !== "0.00" ? "" : "hidden has-[input]:block"}`}>
                                <CashflowPartialAmount
                                  entryId={row.id}
                                  description={row.description}
                                  status={row.status}
                                  kind={row.kind}
                                  paidAmount={row.paidAmount}
                                  remaining={row.remaining}
                                  canWrite={canWrite}
                                />
                              </div>
                              {row.status === "PARTIAL" && row.paidAmount !== "0.00" ? null : <span className="text-muted peer-has-[input]:hidden">—</span>}
                            </td>
                            <td className="block whitespace-nowrap lg:table-cell lg:px-2 lg:py-2 lg:text-right">
                              <p className="text-xs text-muted lg:hidden">Real</p>
                              {row.realAmount !== "0.00" ? <p className={tone}>{sign}{formatMoneyBR(row.realAmount)}</p> : <p className="text-muted">—</p>}
                            </td>
                            <td className="block whitespace-nowrap lg:table-cell lg:px-2 lg:py-2 lg:text-right">
                              <p className="text-xs text-muted lg:hidden">Saldo projetado</p>
                              <p className={`font-medium ${row.projectedAccumulated.startsWith("-") ? "text-danger" : ""}`} data-testid={`acc-proj-${row.id}`}>{money(row.projectedAccumulated)}</p>
                            </td>
                            <td className="block whitespace-nowrap lg:table-cell lg:px-4 lg:py-2 lg:text-right">
                              <p className="text-xs text-muted lg:hidden">Saldo real</p>
                              <p className={`font-medium ${row.realAccumulated.startsWith("-") ? "text-danger" : ""}`} data-testid={`acc-real-${row.id}`}>{money(row.realAccumulated)}</p>
                            </td>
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

          <p className="mt-2 text-xs text-muted">O saldo final projetado soma todos os movimentos do mês. O saldo final real soma só as baixas conciliadas. Pendentes de meses anteriores em aberto entram no projetado; os já baixados e ainda não conciliados aparecem para acompanhamento, sem repetir o valor no saldo. Os filtros recortam só a lista: os saldos consideram o mês inteiro.</p>
        </>
      )}
    </div>
  );
}
