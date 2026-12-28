"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { todayYmd } from "@/lib/dates/ymd";
import { fromCents, toCents } from "@/lib/finance/money";
import { percentLabel, percentOfCents, settlementNet } from "@/lib/finance/acerto";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { formatMoneyBR, parseMoneyBR } from "@/lib/validation/money";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import type { acertoContext } from "@/server/services/acerto.service";
import { acertoTransferAction, createAcertoAction, ignoreHuntAction, restoreHuntAction } from "./acerto-actions";
import { ReasonAction } from "./reason-action";

type Ctx = NonNullable<Awaited<ReturnType<typeof acertoContext>>>;
const cents = (v: string): bigint => { const p = parseMoneyBR(v); return p === null ? 0n : (toCents(p) ?? 0n); };
const br = (c: bigint) => formatMoneyBR(fromCents(c));

function useAct() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (action: () => Promise<ActionState>, onOk?: () => void) =>
    start(async () => {
      setError(null);
      const r = await safeAction(action);
      if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
      onOk?.();
      router.refresh();
    });
  return { run, pending, error };
}

/** Escolhe cliente e processo; a tela recarrega com os contratos e o saldo deles. */
export function AcertoPicker({ client, kase, canCases }: { client: { id: string; name: string } | null; kase: { id: string; label: string } | null; canCases: boolean }) {
  const router = useRouter();
  const go = (cliente: string, processo = "") => router.replace(`/financeiro/acerto${cliente ? `?cliente=${cliente}${processo ? `&processo=${processo}` : ""}` : ""}`, { scroll: false });
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Field label="Cliente" htmlFor="ac-client"><ClientPicker id="ac-client" value={client?.id ?? ""} label={client?.name ?? ""} onChange={(id) => go(id)} /></Field>
      {canCases && client ? (
        <Field label="Processo" htmlFor="ac-case"><CasePicker key={client.id} id="ac-case" value={kase?.id ?? ""} label={kase?.label ?? ""} clientId={client.id} onChange={(id) => go(client.id, id)} /></Field>
      ) : null}
    </div>
  );
}

export function AcertoForm({ data, accounts, timezone }: { data: Ctx; accounts: { id: string; name: string }[]; timezone: string }) {
  const { run, pending, error } = useAct();
  const [requestKey, setRequestKey] = React.useState(() => crypto.randomUUID());
  const first = data.contracts.find((c) => c.open !== "0.00");
  const [contractId, setContractId] = React.useState(first?.id ?? "");
  const [gross, setGross] = React.useState("");
  const [feeTyped, setFee] = React.useState<string | null>(null);
  const [expenses, setExpenses] = React.useState<{ description: string; amount: string }[]>([]);
  const [date, setDate] = React.useState(() => todayYmd(timezone));
  const [accountId, setAccount] = React.useState(accounts[0]?.id ?? "");
  const [alreadyReceived, setAlready] = React.useState(false);
  const [checked, setChecked] = React.useState(false);

  const contract = data.contracts.find((c) => c.id === contractId);
  const grossC = cents(gross);
  let suggested = contract?.open ? cents(contract.open) : contract?.fixedAmount ? cents(contract.fixedAmount) : contract?.percent ? percentOfCents(grossC, contract.percent) : 0n;
  if (suggested > grossC) suggested = grossC;
  const fee = feeTyped ?? (suggested ? fromCents(suggested).replace(".", ",") : "");
  const feeC = cents(fee);
  const { net } = settlementNet(grossC, feeC, expenses.map((e) => cents(e.amount)));
  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setChecked(false); };
  const setExpense = edit(setExpenses);

  return (
    <form
      className="space-y-4"
      aria-label="Acerto de contas"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createAcertoAction({ requestKey, clientId: data.client.id, caseId: data.case?.id ?? "", contractId, gross, fee, expenses, date, accountId, alreadyReceived, checked }), () => {
          setRequestKey(crypto.randomUUID());
          setGross(""); setFee(null); setExpenses([]); setChecked(false); setAlready(false);
        });
      }}
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      {data.openFees.length ? (
        <Alert tone="warning">Este cliente já tem honorários lançados em aberto: {data.openFees.map((f) => `${f.description} (${formatMoneyBR(f.open)})`).join("; ")}. Confira para não cobrar duas vezes.</Alert>
      ) : null}
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Valor liberado (R$)" htmlFor="ac-gross" required><Input id="ac-gross" inputMode="decimal" placeholder="0,00" value={gross} onChange={(e) => edit(setGross)(e.target.value)} /></Field>
        <Field label="Data da liberação" htmlFor="ac-date" required><Input id="ac-date" type="date" value={date} onChange={(e) => edit(setDate)(e.target.value)} /></Field>
        <Field label="Contrato de honorários" htmlFor="ac-contract">
          <Select id="ac-contract" value={contractId} onChange={(e) => { edit(setContractId)(e.target.value); setFee(null); }}>
            <option value="">Sem contrato</option>
            {data.contracts.map((c) => <option key={c.id} value={c.id}>{c.title} · {c.percent ? percentLabel(c.percent) : formatMoneyBR(c.fixedAmount)}{c.open !== null ? (c.open === "0.00" ? " · já recebido" : ` · falta ${formatMoneyBR(c.open)}`) : ""}</option>)}
          </Select>
        </Field>
        <Field label="Honorários retidos (R$)" htmlFor="ac-fee" hint={contract?.baseNote ? `O contrato diz: sobre ${contract.baseNote}. Ajuste se a base não for o valor liberado.` : "Calculado pelo contrato sobre o valor liberado; pode ajustar."}>
          <Input id="ac-fee" inputMode="decimal" placeholder="0,00" value={fee} onChange={(e) => edit<string | null>(setFee)(e.target.value)} />
        </Field>
        <Field label="Conta que recebe o retido" htmlFor="ac-account">
          <Select id="ac-account" value={accountId} onChange={(e) => edit(setAccount)(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
      </div>
      <div className="space-y-2">
        {expenses.map((x, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Input aria-label={`Descrição da despesa ${i + 1}`} className="min-w-48 flex-1" placeholder="Despesa (custas, perícia…)" value={x.description} onChange={(e) => setExpense(expenses.map((y, j) => (j === i ? { ...y, description: e.target.value } : y)))} />
            <Input aria-label={`Valor da despesa ${i + 1}`} className="w-32" inputMode="decimal" placeholder="0,00" value={x.amount} onChange={(e) => setExpense(expenses.map((y, j) => (j === i ? { ...y, amount: e.target.value } : y)))} />
            <Button type="button" variant="ghost" size="sm" onClick={() => setExpense(expenses.filter((_, j) => j !== i))}>Tirar</Button>
          </div>
        ))}
        <Button type="button" variant="secondary" size="sm" onClick={() => setExpense([...expenses, { description: "", amount: "" }])}>Adicionar despesa</Button>
      </div>
      <dl className="max-w-md space-y-1 rounded-lg border border-border p-3 text-sm tabular-nums" data-testid="acerto-conta">
        <div className="flex justify-between"><dt>Valor liberado</dt><dd>{br(grossC)}</dd></div>
        <div className="flex justify-between"><dt>Honorários</dt><dd>− {br(feeC)}</dd></div>
        {expenses.filter((e) => cents(e.amount)).map((e, i) => <div key={i} className="flex justify-between"><dt>{e.description || "Despesa"}</dt><dd>− {br(cents(e.amount))}</dd></div>)}
        <div className="flex justify-between border-t border-border pt-1 font-semibold"><dt>Líquido do cliente</dt><dd className={net < 0n ? "text-danger" : ""}>{br(net)}</dd></div>
      </dl>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={alreadyReceived} onChange={(e) => edit(setAlready)(e.target.checked)} />
        <span>Este valor já foi registrado como recebido em Dinheiro de terceiros (guardado deste cliente: {formatMoneyBR(data.custody)}).</span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
        <span>Conferi a conta e que o contrato ou uma autorização do cliente permite reter estes valores.</span>
      </label>
      <p className="text-xs text-muted">O sistema não calcula imposto, INSS, sucumbência nem valor pago direto ao cliente: ajuste os campos se houver. Nada é enviado ao cliente.</p>
      <Button type="submit" loading={pending} disabled={!checked || grossC <= 0n || net < 0n}>Registrar o acerto</Button>
    </form>
  );
}

export function AcertoTransfer({ id, timezone, net }: { id: string; timezone: string; net: string }) {
  const { run, pending, error } = useAct();
  const [date, setDate] = React.useState(() => todayYmd(timezone));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input type="date" aria-label="Data do repasse" className="w-40" value={date} onChange={(e) => setDate(e.target.value)} />
      <Button size="sm" loading={pending} onClick={() => run(() => acertoTransferAction(id, date))}>Já fiz o repasse de {formatMoneyBR(net)}</Button>
      {error ? <p role="alert" className="w-full text-xs text-danger">{error}</p> : null}
    </div>
  );
}

export function HuntIgnoreButton({ caseId, kind }: { caseId: string; kind: string }) {
  return <ReasonAction label="Ignorar" confirmLabel="Confirmar" placeholder="Por que ignorar?" action={(reason) => ignoreHuntAction(caseId, kind, reason)} />;
}

export function HuntRestoreButton({ caseId, kind }: { caseId: string; kind: string }) {
  const { run, pending, error } = useAct();
  return (
    <span>
      <Button variant="ghost" size="sm" loading={pending} onClick={() => run(() => restoreHuntAction(caseId, kind))}>Voltar para a lista</Button>
      {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
    </span>
  );
}
