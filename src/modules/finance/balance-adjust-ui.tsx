"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { fromCents, toCents } from "@/lib/finance/money";
import { safeAction } from "@/lib/safe-action";
import { formatMoneyBR, parseSignedMoneyBR } from "@/lib/validation/money";
import { executeFinanceBalanceAdjustAction } from "./balance-adjust-actions";

function money(value: string) {
  return value.startsWith("-") ? `−${formatMoneyBR(value.slice(1))}` : formatMoneyBR(value);
}

function signedCents(value: string) {
  const negative = value.startsWith("-");
  const cents = toCents(negative ? value.slice(1) : value) ?? 0n;
  return negative ? -cents : cents;
}

export function BalanceAdjustForm({
  accountId,
  cutoffDate,
  estimatedClosingReal,
  canWrite,
}: {
  accountId: string;
  cutoffDate: string;
  estimatedClosingReal: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const [informed, setInformed] = React.useState("");
  const [checked, setChecked] = React.useState(false);
  const parsed = parseSignedMoneyBR(informed);
  const delta = parsed === null ? null : fromCents(signedCents(parsed) - signedCents(estimatedClosingReal));

  if (!canWrite) {
    return <p className="text-sm text-muted">Seu perfil consulta o financeiro, mas não lança o acerto. Peça a quem tem permissão de lançar.</p>;
  }

  return (
    <form
      className="space-y-4"
      aria-label="Acerto financeiro"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          setDone(null);
          const r = await safeAction(() => executeFinanceBalanceAdjustAction({ accountId, cutoffDate, informedBalance: informed, checked }));
          if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
          const adj = r.data?.adjustmentAmount
            ? ` Acerto de ${money(r.data.adjustmentKind === "PAYABLE" ? `-${r.data.adjustmentAmount}` : r.data.adjustmentAmount)} lançado, pago e conciliado.`
            : " O saldo já coincidia; nenhum acerto extra foi lançado.";
          setDone(`Movimentos atualizados.${adj} Saldo real do mês: ${money(r.data?.closingReal ?? estimatedClosingReal)}.`);
          setChecked(false);
          router.refresh();
        });
      }}
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      <Field label="Saldo do mês" htmlFor="saldo-mes" hint="Saldo final real que a conta deve ter neste mês, depois da conciliação.">
        <Input id="saldo-mes" name="saldo" inputMode="decimal" value={informed} onChange={(e) => { setInformed(e.target.value); setChecked(false); }} placeholder="0,00" required aria-label="Saldo do mês" />
      </Field>
      <dl className="max-w-md space-y-1 rounded-lg border border-border p-3 text-sm tabular-nums" data-testid="acerto-financeiro-previa">
        <div className="flex justify-between"><dt>Saldo real estimado após conciliar</dt><dd>{money(estimatedClosingReal)}</dd></div>
        <div className="flex justify-between"><dt>Saldo informado</dt><dd>{parsed === null ? "—" : money(parsed)}</dd></div>
        <div className="flex justify-between border-t border-border pt-1 font-semibold">
          <dt>Acerto</dt>
          <dd>{delta === null ? "—" : delta === "0.00" ? "Nenhum" : `${signedCents(delta) > 0n ? "Receber" : "Pagar"} ${money(delta.startsWith("-") ? delta.slice(1) : delta)}`}</dd>
        </div>
      </dl>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>Confirmo quitar e conciliar os movimentos até a data de corte e lançar o acerto para o saldo informado.</span>
      </label>
      <Button type="submit" loading={pending} disabled={!checked || parsed === null}>Executar acerto financeiro</Button>
    </form>
  );
}
