"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { formatYmd } from "@/lib/dates/ymd";
import { fromCents, toCents } from "@/lib/finance/money";
import { safeAction } from "@/lib/safe-action";
import { formatMoneyBR, parseSignedMoneyBR } from "@/lib/validation/money";
import type { BalanceAdjustRow } from "@/server/services/finance-balance-adjust.service";
import { executeFinanceBalanceAdjustAction } from "./balance-adjust-actions";

function money(value: string) {
  return value.startsWith("-") ? `−${formatMoneyBR(value.slice(1))}` : formatMoneyBR(value);
}

function signedCents(value: string) {
  const negative = value.startsWith("-");
  const cents = toCents(negative ? value.slice(1) : value) ?? 0n;
  return negative ? -cents : cents;
}

const sum = (values: string[]) => values.reduce((total, v) => total + signedCents(v), 0n);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A receber em aberto ou vencido começa desmarcado: dar como recebido o que não entrou infla o caixa. */
const startsChecked = (row: BalanceAdjustRow) => !(row.kind === "RECEIVABLE" && row.action === "settle");

function actionLabel(row: BalanceAdjustRow) {
  if (row.action === "done") return "Já conciliado";
  if (row.action === "reconcile") return "Conciliar";
  return row.kind === "RECEIVABLE" ? "Dar como recebido e conciliar" : "Dar como pago e conciliar";
}

export function BalanceAdjust({
  accountId,
  accountName,
  cutoffDate,
  currentClosingReal,
  baseClosingReal,
  rows,
  blockedReason,
}: {
  accountId: string;
  accountName: string;
  cutoffDate: string;
  currentClosingReal: string;
  baseClosingReal: string;
  rows: BalanceAdjustRow[];
  /** Por que este usuário não executa (só vê a prévia); null quando pode. */
  blockedReason: string | null;
}) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [informed, setInformed] = React.useState("");
  const [confirmed, setConfirmed] = React.useState(false);
  // Só o que o usuário mexeu; o resto segue o padrão da linha, mesmo depois de atualizar a tela.
  const [choice, setChoice] = React.useState<Record<string, boolean>>({});

  const selectable = rows.filter((r) => r.action !== "done");
  const isChecked = (row: BalanceAdjustRow) => row.action !== "done" && (choice[row.id] ?? startsChecked(row));
  const selected = selectable.filter(isChecked);
  const toReceive = selected.filter((r) => r.action === "settle" && r.kind === "RECEIVABLE");
  const toPay = selected.filter((r) => r.action === "settle" && r.kind === "PAYABLE");
  const onlyReconcile = selected.filter((r) => r.action === "reconcile");

  const estimatedCents = signedCents(baseClosingReal) + sum(selected.map((r) => r.realEffect));
  const estimated = fromCents(estimatedCents);
  const parsed = parseSignedMoneyBR(informed);
  const delta = parsed === null ? null : signedCents(parsed) - estimatedCents;
  const deltaLabel = delta === null ? "—" : delta === 0n ? "Nenhum" : `${delta > 0n ? "Receber" : "Pagar"} ${money(fromCents(delta > 0n ? delta : -delta))}`;

  const toggle = (changes: Record<string, boolean>) => {
    setChoice((current) => ({ ...current, ...changes }));
    setConfirmed(false);
  };
  const toggleAll = (value: boolean) => toggle(Object.fromEntries(selectable.map((r) => [r.id, value])));

  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card><CardBody><p className="text-xs text-muted">Saldo final real atual</p><p data-testid="saldo-real-atual" className="mt-1 text-xl font-semibold tabular-nums">{money(currentClosingReal)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Saldo real estimado com os marcados</p><p data-testid="saldo-real-estimado" className="mt-1 text-xl font-semibold tabular-nums">{money(estimated)}</p></CardBody></Card>
        <Card><CardBody><p className="text-xs text-muted">Movimentos marcados</p><p data-testid="acerto-contagem" className="mt-1 text-xl font-semibold tabular-nums">{selected.length}</p><p className="text-xs text-muted">{toReceive.length + toPay.length} a quitar</p></CardBody></Card>
      </div>

      <Card className="mb-4">
        <CardHeader title="Movimentos até a data" description={`Vencimentos até ${formatYmd(cutoffDate)} na conta ${accountName}. Marque só o que de fato entrou ou saiu: a receber em aberto ou vencido começa desmarcado.`} />
        {rows.length === 0 ? (
          <CardBody><p className="text-sm text-muted">Nenhum movimento até esta data. O acerto ainda pode ajustar o saldo do mês.</p></CardBody>
        ) : (
          <fieldset disabled={pending} className="min-w-0">
            <legend className="sr-only">Movimentos que entram no acerto</legend>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
              <Button size="sm" variant="secondary" onClick={() => toggleAll(true)} disabled={selected.length === selectable.length}>Marcar todos</Button>
              <Button size="sm" variant="secondary" onClick={() => toggleAll(false)} disabled={selected.length === 0}>Desmarcar todos</Button>
              <span className="text-xs text-muted" aria-live="polite">{selected.length} de {selectable.length} marcados</span>
            </div>
            <ul className="divide-y divide-border">
              {rows.map((row) => (
                <li key={row.id} className="flex items-start gap-1 px-2 py-1">
                  <label className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={isChecked(row)}
                      disabled={row.action === "done"}
                      onChange={(e) => toggle({ [row.id]: e.target.checked })}
                      aria-label={`Incluir ${row.description}, vencimento ${formatYmd(row.dueDate)}`}
                    />
                  </label>
                  <div className="flex min-w-0 flex-1 flex-col gap-1 py-2 pr-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <div className="min-w-0">
                      <Link href={`/financeiro/lancamentos/${row.id}`} className="break-words text-sm font-medium text-primary-text hover:underline">{row.description}</Link>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                        <span className="tabular-nums">{formatYmd(row.dueDate)}</span>
                        <span>{row.kind === "RECEIVABLE" ? "A receber" : "A pagar"}</span>
                        <Badge tone={row.statusLabel === "Vencido" ? "danger" : row.status === "PAID" ? "success" : "neutral"}>{row.statusLabel}</Badge>
                        <span>{row.reconciled ? "Conciliado" : "Não conciliado"}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted">{actionLabel(row)}</p>
                    </div>
                    {row.action === "done" ? null : (
                      <p className="shrink-0 text-sm tabular-nums sm:text-right">
                        <span className="text-xs text-muted sm:block">No saldo </span>
                        <span className={row.realEffect.startsWith("-") ? "text-danger" : ""}>{money(row.realEffect)}</span>
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </fieldset>
        )}
      </Card>

      <Card>
        <CardHeader title="Definir o saldo do mês" description="O sistema quita e concilia só os movimentos marcados e lança o acerto na data de corte, já pago e conciliado." />
        <CardBody>
          <form
            className="space-y-4"
            aria-label="Acerto financeiro"
            onSubmit={(e) => {
              e.preventDefault();
              if (blockedReason) return;
              const entryIds = selected.map((r) => r.id);
              start(async () => {
                setError(null);
                setDone(null);
                const r = await safeAction(() => executeFinanceBalanceAdjustAction({ accountId, cutoffDate, informedBalance: informed, checked: confirmed, entryIds }));
                if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
                const adj = r.data?.adjustmentAmount
                  ? ` Acerto de ${money(r.data.adjustmentKind === "PAYABLE" ? `-${r.data.adjustmentAmount}` : r.data.adjustmentAmount)} lançado, pago e conciliado.`
                  : " O saldo já coincidia; nenhum acerto extra foi lançado.";
                setDone(`Movimentos atualizados.${adj}${r.data?.closingReal ? ` Saldo real do mês: ${money(r.data.closingReal)}.` : ""}`);
                setConfirmed(false);
                router.refresh();
              });
            }}
          >
            {error ? <Alert tone="error">{error}</Alert> : null}
            {done ? <Alert tone="success">{done}</Alert> : null}
            <Field label="Saldo do mês" htmlFor="saldo-mes" hint="Saldo final real que a conta deve ter neste mês, depois da conciliação.">
              <Input id="saldo-mes" name="saldo" inputMode="decimal" value={informed} onChange={(e) => { setInformed(e.target.value); setConfirmed(false); }} placeholder="0,00" required aria-label="Saldo do mês" />
            </Field>
            <dl className="max-w-md space-y-1 rounded-lg border border-border p-3 text-sm tabular-nums" data-testid="acerto-financeiro-previa">
              <div className="flex justify-between gap-3"><dt>Saldo real estimado com os marcados</dt><dd className="whitespace-nowrap">{money(estimated)}</dd></div>
              <div className="flex justify-between gap-3"><dt>Saldo informado</dt><dd className="whitespace-nowrap">{parsed === null ? "—" : money(parsed)}</dd></div>
              <div className="flex justify-between gap-3 border-t border-border pt-1 font-semibold"><dt>Acerto</dt><dd className="text-right">{deltaLabel}</dd></div>
            </dl>
            {blockedReason ? (
              <p className="text-sm text-muted">{blockedReason}</p>
            ) : (
              <>
                <div className="max-w-md space-y-1 text-sm" data-testid="acerto-financeiro-resumo">
                  <p className="font-semibold">Ao executar:</p>
                  <ul className="list-disc space-y-1 pl-5">
                    <li>{plural(toReceive.length, "título será dado como recebido", "títulos serão dados como recebidos")}, total {money(fromCents(sum(toReceive.map((r) => r.remaining))))}</li>
                    <li>{plural(toPay.length, "título será dado como pago", "títulos serão dados como pagos")}, total {money(fromCents(sum(toPay.map((r) => r.remaining))))}</li>
                    <li>{plural(onlyReconcile.length, "movimento já baixado será apenas conciliado", "movimentos já baixados serão apenas conciliados")}</li>
                    <li>Lançamento de acerto: {deltaLabel === "—" ? "informe o saldo do mês" : deltaLabel.toLowerCase().replace("r$", "R$")}</li>
                  </ul>
                </div>
                <Alert tone="warning">Não há como desfazer tudo de uma vez: cada baixa, conciliação e o próprio acerto se desfazem um por um.</Alert>
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>Confirmo quitar e conciliar os movimentos marcados e lançar o acerto para o saldo informado.</span>
                </label>
                <Button type="submit" loading={pending} disabled={!confirmed || parsed === null}>Executar acerto financeiro</Button>
              </>
            )}
          </form>
        </CardBody>
      </Card>
    </>
  );
}
