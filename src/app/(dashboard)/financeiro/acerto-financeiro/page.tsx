import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { formatYmd, isYmd, todayYmd } from "@/lib/dates/ymd";
import { formatMoneyBR } from "@/lib/validation/money";
import { uuidSchema } from "@/lib/validation/common";
import { BalanceAdjustForm } from "@/modules/finance/balance-adjust-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { previewFinanceBalanceAdjust } from "@/server/services/finance-balance-adjust.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";

export const metadata: Metadata = { title: "Acerto financeiro" };

function money(value: string) {
  return value.startsWith("-") ? `−${formatMoneyBR(value.slice(1))}` : formatMoneyBR(value);
}

const ACTION_LABEL = { settle: "Quitar e conciliar", reconcile: "Conciliar", done: "Já conciliado" } as const;

export default async function BalanceAdjustPage({ searchParams }: { searchParams: Promise<{ conta?: string; data?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const accountId = sp.conta && uuidSchema.safeParse(sp.conta).success ? sp.conta : "";
  const cutoffDate = sp.data && isYmd(sp.data) ? sp.data : today;
  const canWrite = can(ctx, "finance:write");
  const accounts = await listAccounts(ctx, { includeInactive: true });
  let preview: Awaited<ReturnType<typeof previewFinanceBalanceAdjust>> | null = null;
  let previewError: string | null = null;
  if (accountId) {
    try {
      preview = await previewFinanceBalanceAdjust(ctx, { accountId, cutoffDate });
    } catch (err) {
      if (err instanceof ValidationError || err instanceof ConflictError || err instanceof NotFoundError) previewError = err.message;
      else throw err;
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Acerto financeiro" description="Quita e concilia os movimentos da conta até a data de corte e lança um acerto para o saldo real do mês coincidir com o valor informado." />
      <FinanceNav current="acerto-financeiro" />

      <Card className="mb-4">
        <CardHeader title="Consultar" description="Escolha a conta e a data de corte. Entram os vencimentos até essa data, inclusive pendentes de meses anteriores." />
        <CardBody>
          <form method="get" className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end" aria-label="Filtros do acerto financeiro">
            <label className="grid gap-1 text-sm">
              <span className="text-muted">Conta</span>
              <Select name="conta" defaultValue={accountId} required aria-label="Conta">
                <option value="">Selecione a conta</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? "" : " (inativa)"}</option>)}
              </Select>
            </label>
            <label className="grid gap-1 text-sm">
              <span className="text-muted">Data de corte</span>
              <input id="data" name="data" type="date" defaultValue={cutoffDate} required max={today} className="h-10 w-full rounded-lg border border-[var(--field-border)] bg-surface px-3.5 text-sm text-fg" aria-label="Data de corte" />
            </label>
            <Button type="submit">Ver movimentos</Button>
          </form>
          {accounts.length === 0 ? <p className="mt-3 text-sm text-muted">Nenhuma conta cadastrada. <Link className="text-primary-text hover:underline" href="/financeiro/cadastros">Cadastre a primeira</Link>.</p> : null}
        </CardBody>
      </Card>

      {!accountId ? (
        <p className="text-sm text-muted">Selecione a conta e a data de corte para carregar os movimentos.</p>
      ) : previewError ? (
        <Alert tone="error">{previewError}</Alert>
      ) : !preview ? (
        <p className="text-sm text-muted">Conta não encontrada.</p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3">
            <Card><CardBody><p className="text-xs text-muted">Saldo final real atual</p><p data-testid="saldo-real-atual" className="mt-1 text-xl font-semibold tabular-nums">{money(preview.currentClosingReal)}</p></CardBody></Card>
            <Card><CardBody><p className="text-xs text-muted">Saldo real após quitar e conciliar</p><p data-testid="saldo-real-estimado" className="mt-1 text-xl font-semibold tabular-nums">{money(preview.estimatedClosingReal)}</p></CardBody></Card>
            <Card><CardBody><p className="text-xs text-muted">Movimentos a tratar</p><p data-testid="acerto-contagem" className="mt-1 text-xl font-semibold tabular-nums">{preview.reconcileCount}</p><p className="text-xs text-muted">{preview.settleCount} a quitar</p></CardBody></Card>
          </div>

          <Card className="mb-4">
            <CardHeader title="Movimentos até a data" description={`Vencimentos até ${formatYmd(preview.cutoffDate)} na conta ${preview.account.name}.`} />
            {preview.rows.length === 0 ? (
              <CardBody><p className="text-sm text-muted">Nenhum movimento até esta data. O acerto ainda pode ajustar o saldo do mês.</p></CardBody>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted">
                    <tr>
                      <th className="px-4 py-2 font-medium">Vencimento</th>
                      <th className="px-2 py-2 font-medium">Descrição</th>
                      <th className="px-2 py-2 font-medium">Situação</th>
                      <th className="px-2 py-2 font-medium">Conciliação</th>
                      <th className="px-4 py-2 font-medium">No acerto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => (
                      <tr key={row.id} className="border-t border-border">
                        <td className="px-4 py-2 tabular-nums">{formatYmd(row.dueDate)}</td>
                        <td className="px-2 py-2">
                          <Link href={`/financeiro/lancamentos/${row.id}`} className="text-primary-text hover:underline">{row.description}</Link>
                          <span className="ml-2 text-xs text-muted">{row.kind === "RECEIVABLE" ? "A receber" : "A pagar"}</span>
                        </td>
                        <td className="px-2 py-2"><Badge tone={row.statusLabel === "Vencido" ? "danger" : row.status === "PAID" ? "success" : "neutral"}>{row.statusLabel}</Badge></td>
                        <td className="px-2 py-2">{row.reconciled ? "Conciliado" : "Não conciliado"}</td>
                        <td className="px-4 py-2">{ACTION_LABEL[row.action]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Definir o saldo do mês" description="O sistema quita o que estiver em aberto ou vencido, marca como pago, concilia e lança o acerto na data de corte, já pago e conciliado." />
            <CardBody>
              <BalanceAdjustForm accountId={preview.account.id} cutoffDate={preview.cutoffDate} estimatedClosingReal={preview.estimatedClosingReal} canWrite={canWrite && Boolean(accounts.find((a) => a.id === preview.account.id)?.active)} />
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
}
