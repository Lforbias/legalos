import type { Metadata } from "next";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { fromCents } from "@/lib/finance/money";
import { StatementClientField, ThirdPartyForms, ThirdPartyReverseButton } from "@/modules/finance/books-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { ScreenExport } from "@/modules/export/screen-export";
import { can } from "@/server/context";
import { listAccounts } from "@/server/services/finance.service";
import { thirdPartyOverview } from "@/server/services/ledger.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Dinheiro de terceiros" };

export default async function ThirdPartyPage() {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const [ov, accounts] = await Promise.all([
    thirdPartyOverview(ctx),
    listAccounts(ctx),
  ]);
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title="Dinheiro de terceiros" description="Alvarás, depósitos e valores que pertencem ao cliente ficam separados do resultado do escritório, com o saldo de cada cliente sempre à vista." actions={<div className="flex flex-wrap items-center gap-3">{can(ctx, "finance:write") ? <a className="text-sm text-primary-text underline" href="/financeiro/acerto">Caiu um alvará? Fazer o acerto</a> : null}<ScreenExport params={{ tela: "terceiros" }} /></div>} />
      <FinanceNav current="terceiros" />
      <div className="grid gap-3 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs text-muted">Devido aos clientes</p><p className="mt-1 text-xl font-semibold tabular-nums">{formatMoneyBR(ov.total)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Na conta de terceiros (razão)</p><p className="mt-1 text-xl font-semibold tabular-nums">{formatMoneyBR(ov.custodyBank)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Conferência</p><p className={`mt-1 text-xl font-semibold ${ov.consistent ? "text-success" : "text-danger"}`}>{ov.consistent ? "Bate" : "Não bate"}</p></CardBody></Card>
      </div>
      {!ov.consistent ? <Alert tone="error">O saldo da conta de terceiros não bate com o devido aos clientes. Revise os últimos movimentos.</Alert> : null}
      {can(ctx, "finance:write") ? (
        <Card>
          <CardHeader title="Novo movimento" description="Cada movimento entra no razão com o cliente identificado e na auditoria." />
          <ThirdPartyForms accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} today={todayYmd(ctx.timezone)} balances={Object.fromEntries(ov.clients.flatMap((c) => (c.clientId ? [[c.clientId, c.balance]] : [])))} canCases={can(ctx, "cases:read")} />
        </Card>
      ) : null}
      <Card>
        <CardHeader title="Saldo por cliente" />
        {ov.clients.length ? (
          <ul className="divide-y divide-border">
            {ov.clients.map((c) => (
              <li key={c.clientId ?? "x"} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                <span>{c.name}{c.last ? <span className="ml-2 text-xs text-muted">último movimento {formatYmd(c.last)}</span> : null}</span>
                <span className="ml-auto font-medium tabular-nums">{formatMoneyBR(c.balance)}</span>
                {c.clientId ? <a className="text-primary-text underline print:hidden" href={`/api/financeiro/extrato?cliente=${c.clientId}`}>Extrato (PDF)</a> : null}
              </li>
            ))}
          </ul>
        ) : <CardBody><p className="text-sm text-muted">Nenhum cliente com saldo guardado.</p></CardBody>}
        {/* extrato por período, inclusive de cliente que já não tem saldo */}
        <form action="/api/financeiro/extrato" method="get" className="flex flex-wrap items-end gap-2 border-t border-border px-5 py-3 text-sm print:hidden">
          <div className="w-64 space-y-1"><label htmlFor="ex-client" className="block text-xs text-muted">Extrato do cliente</label><StatementClientField id="ex-client" name="cliente" /></div>
          <label className="space-y-1"><span className="block text-xs text-muted">De</span><input type="date" name="de" className="h-10 rounded-lg border border-border bg-bg/45 px-3" /></label>
          <label className="space-y-1"><span className="block text-xs text-muted">Até</span><input type="date" name="ate" className="h-10 rounded-lg border border-border bg-bg/45 px-3" /></label>
          <button type="submit" className="h-10 cursor-pointer rounded-lg border border-border px-3 hover:bg-surface-2">Extrato (PDF)</button>
        </form>
      </Card>
      <Card>
        <CardHeader title="Últimos movimentos" />
        {ov.recent.length ? (
          <ul className="divide-y divide-border">
            {ov.recent.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 px-5 py-2 text-sm">
                <span>{formatYmd(m.date)} · {m.description}{m.reversed ? <span className="ml-2 text-xs text-muted">(estornado)</span> : null}</span>
                <span className={`tabular-nums ${BigInt(m.amount) < 0n ? "text-danger" : "text-success"}`}>{formatMoneyBR(fromCents(BigInt(m.amount)))}</span>
                {m.reversible && can(ctx, "finance:manage") ? <ThirdPartyReverseButton id={m.id} /> : null}
              </li>
            ))}
          </ul>
        ) : <CardBody><p className="text-sm text-muted">Sem movimentos.</p></CardBody>}
      </Card>
    </div>
  );
}
