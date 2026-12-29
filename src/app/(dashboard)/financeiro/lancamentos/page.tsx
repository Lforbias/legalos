import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { AccessDenied } from "@/components/layout/access-denied";
import { ExportLinks, exportQuery } from "@/modules/export/export-links";
import { PageHeader } from "@/components/layout/page-header";
import { MobileFilters } from "@/components/layout/mobile-filters";
import { PageActionsMenu } from "@/components/layout/page-actions-menu";
import { Pagination } from "@/components/ui/pagination";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants as bv } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/form";
import { todayYmd, formatYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { chargeBadgeLabel, chargeFilter, needsChargeSignal } from "@/lib/finance/charge-status";
import { fromCents, toCents } from "@/lib/finance/money";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ENTRY_STATUS_LABEL, ENTRY_TYPE_LABEL } from "@/modules/finance/schemas";
import { can } from "@/server/context";
import { listAccounts, listCategories, listEntries } from "@/server/services/finance.service";
import { pixQuickChargeInfo } from "@/server/services/fee-pix-itau.service";
import { QuickPixButton } from "@/modules/finance/pix-itau-ui";
import { QuickSettleButton, QuickSettleProvider } from "@/modules/finance/quick-settle";
import { requireTenant } from "@/server/session";
import { plural } from "@/lib/format/plural";

export const metadata: Metadata = { title: "Lançamentos" };

type SP = { tipo?: string; status?: string; q?: string; de?: string; ate?: string; cliente?: string; processo?: string; categoria?: string; cobranca?: string; pagina?: string };

export default async function EntriesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const kind = sp.tipo === "receber" ? "RECEIVABLE" : sp.tipo === "pagar" ? "PAYABLE" : undefined;
  const status = sp.status ?? "aberto";
  const cobranca = chargeFilter(sp.cobranca);
  const canWrite = can(ctx, "finance:write");
  const [res, categories, accounts] = await Promise.all([
    listEntries(ctx, { kind, status, q: sp.q, from: sp.de, to: sp.ate, clientId: sp.cliente, caseId: sp.processo, categoryId: sp.categoria, cobranca, page: Number(sp.pagina) || 1 }),
    listCategories(ctx, { includeInactive: true }),
    canWrite ? listAccounts(ctx) : [],
  ]);
  const today = todayYmd(ctx.timezone);
  // em aberto/vencidos interessa o que falta; nos demais, o valor dos lançamentos
  const open = status === "aberto" || status === "vencido";
  const totals = open ? res.totals.remaining : res.totals.amount;
  const diff = totals.difference.startsWith("-") ? `−${formatMoneyBR(totals.difference.slice(1))}` : formatMoneyBR(totals.difference);
  const pix = await pixQuickChargeInfo(ctx, res.items);
  const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
  const filtered = status !== "aberto" || Boolean(sp.tipo || sp.q || sp.de || sp.ate || sp.cliente || sp.processo || sp.categoria || (cobranca !== "todas" ? cobranca : ""));
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(sp)) if (v && k !== "pagina") params[k] = v;
  const filtersToExport = status === "todos" && !(sp.tipo || sp.q || sp.de || sp.ate || sp.cliente || sp.processo || sp.categoria || cobranca !== "todas") ? {} : { ...params, status };
  const exportFilters = exportQuery(filtersToExport);
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Lançamentos" actions={<div className="flex flex-wrap items-center gap-2"><span className="hidden sm:contents"><ExportLinks kind="lancamentos" count={res.total} filters={filtersToExport} /></span><span className="sm:hidden"><PageActionsMenu label="Exportar" items={[{ href: `/api/export?tipo=lancamentos${exportFilters}`, label: exportFilters ? "Excel (filtrado)" : "Exportar Excel", download: true }, { href: `/api/export?tipo=lancamentos&formato=csv${exportFilters}`, label: exportFilters ? "CSV (filtrado)" : "Exportar CSV", download: true }]} /></span>{can(ctx, "finance:write") ? <Link href="/financeiro/lancamentos/novo" className={bv({})}><Plus className="h-4 w-4" aria-hidden /> Novo lançamento</Link> : null}</div>} />
      <FinanceNav current="lancamentos" tipo={sp.tipo} />
      <form key={JSON.stringify(sp)} method="get" className="mb-4 grid gap-2 rounded-lg border border-border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Filtros">
        <Input name="q" defaultValue={sp.q ?? ""} placeholder="Buscar descrição ou parte" aria-label="Buscar" className="lg:col-span-2" />
        <MobileFilters activeCount={[sp.tipo, sp.status, sp.categoria, sp.de, sp.ate, cobranca !== "todas" ? cobranca : ""].filter(Boolean).length}>
        <Select name="tipo" defaultValue={sp.tipo ?? ""} aria-label="Tipo">
          <option value="">A receber e a pagar</option>
          <option value="receber">A receber</option>
          <option value="pagar">A pagar</option>
        </Select>
        <Select name="status" defaultValue={status} aria-label="Situação">
          <option value="aberto">Em aberto</option>
          <option value="vencido">Vencidos</option>
          <option value="pago">Pagos</option>
          <option value="cancelado">Cancelados</option>
          <option value="todos">Todos</option>
        </Select>
        <Select name="categoria" defaultValue={sp.categoria ?? ""} aria-label="Categoria">
          <option value="">Todas as categorias</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <Select name="cobranca" defaultValue={cobranca} aria-label="Cobrança">
          <option value="todas">Todas as cobranças</option>
          <option value="sem">Sem cobrança gerada</option>
          <option value="gerada">Cobrança gerada</option>
        </Select>
        <div className="flex gap-2 lg:col-span-3">
          <Input type="date" name="de" defaultValue={sp.de ?? ""} aria-label="Vencimento de" />
          <Input type="date" name="ate" defaultValue={sp.ate ?? ""} aria-label="Vencimento até" />
        </div>
        </MobileFilters>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4"><Button type="submit" size="sm" variant="secondary">Filtrar</Button>{filtered ? <Link href="/financeiro/lancamentos" className={bv({ variant: "ghost", size: "sm" })}>Limpar filtros</Link> : null}</div>
      </form>

      <QuickSettleProvider>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-sm">
          <span data-testid="entries-count">{res.total} {plural(res.total, "lançamento", "lançamentos")}</span>
          <span className="flex flex-wrap gap-x-4 tabular-nums text-muted" data-testid="entries-totals">
            <span>{open ? "A receber" : "Receitas"} {formatMoneyBR(totals.receivable)}</span>
            <span>{open ? "A pagar" : "Despesas"} <span className={totals.payable === "0.00" ? "" : "text-danger"}>{totals.payable === "0.00" ? "" : "−"}{formatMoneyBR(totals.payable)}</span></span>
            <span>Diferença <span className={totals.difference.startsWith("-") ? "text-danger" : ""}>{diff}</span></span>
          </span>
        </div>
        {res.items.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted">
            <p>{status !== "aberto" ? "Nenhum lançamento encontrado com estes filtros." : sp.q?.trim() ? `Nada em aberto para “${sp.q.trim()}”.` : filtered ? "Nada em aberto com estes filtros." : "Nenhum lançamento em aberto."}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {status === "aberto" && cobranca === "todas" ? <Link href={`/financeiro/lancamentos?${new URLSearchParams({ ...params, status: "todos" })}`} className={bv({ variant: "secondary", size: "sm" })}>Procurar também nos pagos</Link> : null}
              {filtered ? <Link href="/financeiro/lancamentos" className={bv({ variant: "ghost", size: "sm" })}>Limpar filtros</Link> : null}
            </div>
          </div>
        ) : null}
        <ul className="divide-y divide-border">
          {res.items.map((e) => {
            const due = e.dueDate.toISOString().slice(0, 10);
            const overdue = (e.status === "OPEN" || e.status === "PARTIAL") && due < today;
            const remaining = fromCents((toCents(e.amount.toString()) ?? 0n) - (toCents(e.paidAmount.toString()) ?? 0n));
            return (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">
                    <Link href={`/financeiro/lancamentos/${e.id}`} className={overdue ? "text-danger hover:underline" : "text-fg hover:underline"}>{e.description}</Link>{" "}
                    <Badge tone={e.status === "PAID" ? "success" : e.status === "CANCELED" ? "neutral" : overdue ? "danger" : e.status === "PARTIAL" ? "warning" : "info"}>
                      {overdue ? "Vencido" : ENTRY_STATUS_LABEL[e.status]}
                    </Badge>
                    {needsChargeSignal(e.kind, e.status) ? <>{" "}<Badge tone={e.chargeGenerated ? "success" : "warning"}>{chargeBadgeLabel(e.chargeGenerated, e.pixExpired)}</Badge></> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {e.kind === "RECEIVABLE" ? "A receber" : "A pagar"} · {ENTRY_TYPE_LABEL[e.type]} · vence {formatYmd(due)}
                    {e.installmentTotal && e.installmentTotal > 1 ? ` · parcela ${e.installmentNo}/${e.installmentTotal}` : ""}
                    {e.clientName ? ` · ${e.clientName}` : ""}
                    {e.caseTitle ? ` · ${e.caseTitle}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <div className="text-right text-sm tabular-nums">
                    <p className={e.kind === "PAYABLE" ? "text-danger" : undefined}>{e.kind === "PAYABLE" ? "−" : ""}{formatMoneyBR(e.amount.toString())}</p>
                    {e.status === "PARTIAL" ? <p className="text-xs text-muted">restam {formatMoneyBR(remaining)}</p> : null}
                  </div>
                  {canWrite && (e.status === "OPEN" || e.status === "PARTIAL") ? (
                    <QuickSettleButton
                      entryId={e.id}
                      receivable={e.kind === "RECEIVABLE"}
                      amount={remaining}
                      accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
                      accountId={accounts.some((a) => a.id === e.accountId) ? e.accountId! : accounts.length === 1 ? accounts[0]!.id : ""}
                      canUndo={can(ctx, "finance:manage")}
                      description={e.description}
                    />
                  ) : null}
                  {needsChargeSignal(e.kind, e.status) && e.chargeGenerated && !pix[e.id]?.openPix ? <Link href={`/financeiro/lancamentos/${e.id}`} className={bv({ variant: "secondary", size: "sm" })}>Ver cobrança</Link> : null}
                  {canWrite && needsChargeSignal(e.kind, e.status) && !e.chargeGenerated && !pix[e.id] ? <Link href={`/financeiro/lancamentos/${e.id}`} className={bv({ variant: "ghost", size: "sm" })}>Cobrar</Link> : null}
                  {pix[e.id] && (!e.chargeGenerated || pix[e.id]!.openPix) ? <QuickPixButton entryId={e.id} openPix={pix[e.id]!.openPix} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
      </QuickSettleProvider>
      <Pagination basePath="/financeiro/lancamentos" countShownAbove params={params} page={res.page} pages={pages} total={res.total} />
    </div>
  );
}
