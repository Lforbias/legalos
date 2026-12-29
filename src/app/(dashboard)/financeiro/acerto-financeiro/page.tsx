import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/alert";
import { isYmd, todayYmd } from "@/lib/dates/ymd";
import { uuidSchema } from "@/lib/validation/common";
import { BalanceAdjust } from "@/modules/finance/balance-adjust-ui";
import { FinanceNav } from "@/modules/finance/finance-nav";
import { can } from "@/server/context";
import { previewFinanceBalanceAdjust } from "@/server/services/finance-balance-adjust.service";
import { listAccounts } from "@/server/services/finance.service";
import { requireTenant } from "@/server/session";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";

export const metadata: Metadata = { title: "Acerto financeiro" };

export default async function BalanceAdjustPage({ searchParams }: { searchParams: Promise<{ conta?: string; data?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "finance:read")) return <AccessDenied />;
  const sp = await searchParams;
  const today = todayYmd(ctx.timezone);
  const accountId = sp.conta && uuidSchema.safeParse(sp.conta).success ? sp.conta : "";
  const cutoffDate = sp.data && isYmd(sp.data) ? sp.data : today;
  // o servidor exige as duas: o acerto administra e também lança
  const canRun = can(ctx, "finance:manage") && can(ctx, "finance:write");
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

  const blockedReason = !canRun
    ? "Você pode conferir a prévia, mas executar o acerto é só para quem administra o financeiro (permissões “Lançar, editar e dar baixa em movimentações” e “Cadastros financeiros, cancelar lançamentos e estornar baixas”). Peça a quem as tem."
    : accounts.some((a) => a.id === accountId && !a.active)
      ? "Esta conta está inativa: dá para conferir a prévia, mas não executar o acerto."
      : null;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Acerto financeiro" description="Quita e concilia os movimentos que você marcar até a data de corte e lança um acerto para o saldo real do mês coincidir com o valor informado." />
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
        <BalanceAdjust
          key={`${preview.account.id}:${preview.cutoffDate}`}
          accountId={preview.account.id}
          accountName={preview.account.name}
          cutoffDate={preview.cutoffDate}
          currentClosingReal={preview.currentClosingReal}
          baseClosingReal={preview.baseClosingReal}
          rows={preview.rows}
          blockedReason={blockedReason}
        />
      )}
    </div>
  );
}
