"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { addMonthsClamped, fromCents, splitInstallments, toCents } from "@/lib/finance/money";
import { centsBR } from "@/lib/finance/settlement";
import { parseMoneyBR } from "@/lib/validation/money";
import { cancelSettlementAction, createSettlementAction, setInstallmentPaidAction } from "./actions";

type Row = { dueDate: string; amount: string };
const cents = (v: string) => {
  const m = parseMoneyBR(v);
  return m === null ? null : toCents(m);
};

export function SettlementForm({ caseId, members, clients, userId, canFee, startOpen }: { caseId: string; members: { id: string; name: string }[]; clients: { id: string; name: string }[]; userId: string; canFee: boolean; startOpen: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(startOpen);
  const [total, setTotal] = React.useState("");
  const [count, setCount] = React.useState("1");
  const [first, setFirst] = React.useState("");
  const [rows, setRows] = React.useState<Row[]>([]);
  const [v, setV] = React.useState({ clientId: clients[0]?.id ?? "", responsibleId: members.some((m) => m.id === userId) ? userId : (members[0]?.id ?? ""), penaltyPercent: "", penaltyBase: "PARCELA", reportDays: "", feePercent: "", notes: "" });
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((s) => ({ ...s, [k]: e.target.value }));

  if (!open) return <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Registrar acordo</Button>;

  const generate = () => {
    const t = cents(total);
    const n = Number(count);
    if (!t || !Number.isInteger(n) || n < 1 || n > 120 || t < BigInt(n) || !first) return setError("Informe o valor total, o número de parcelas (até 120) e o primeiro vencimento.");
    setError(null);
    setRows(splitInstallments(t, n).map((c, i) => ({ dueDate: addMonthsClamped(first, i), amount: fromCents(c).replace(".", ",") })));
  };
  const edit = (i: number, patch: Partial<Row>) => setRows((all) => all.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const sum = rows.reduce((s, r) => s + (cents(r.amount) ?? 0n), 0n);
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await createSettlementAction({ caseId, ...v, parcels: rows }).catch(() => null);
      if (!res?.ok) return setError(Object.values(res?.fieldErrors ?? {}).flat().filter(Boolean)[0] ?? res?.message ?? "Não foi possível salvar.");
      setOpen(false);
      setRows([]);
      setTotal("");
      router.refresh();
    });
  };

  return (
    <form onSubmit={save} className="space-y-4" data-testid="settlement-form">
      <p className="text-sm text-muted">Copie da ata. Confira datas, multa e prazo antes de salvar: nada é preenchido sozinho.</p>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Valor total" htmlFor="st-total"><Input id="st-total" inputMode="decimal" placeholder="12.000,00" value={total} onChange={(e) => setTotal(e.target.value)} /></Field>
        <Field label="Parcelas" htmlFor="st-count"><Input id="st-count" type="number" min={1} max={120} value={count} onChange={(e) => setCount(e.target.value)} /></Field>
        <Field label="1º vencimento" htmlFor="st-first"><Input id="st-first" type="date" value={first} onChange={(e) => setFirst(e.target.value)} /></Field>
        <div className="self-end"><Button type="button" variant="secondary" onClick={generate}>Gerar parcelas</Button></div>
      </div>
      {rows.length ? (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Parcelas (ajuste se a ata for diferente) · soma {centsBR(sum)}</legend>
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-12 text-xs text-muted">{i + 1}/{rows.length}</span>
                <Input type="date" required aria-label={`Vencimento da parcela ${i + 1}`} value={r.dueDate} onChange={(e) => edit(i, { dueDate: e.target.value })} />
                <Input inputMode="decimal" required aria-label={`Valor da parcela ${i + 1}`} value={r.amount} onChange={(e) => edit(i, { amount: e.target.value })} />
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Multa por atraso (%)" htmlFor="st-penalty"><Input id="st-penalty" inputMode="decimal" value={v.penaltyPercent} onChange={set("penaltyPercent")} /></Field>
        <Field label="Multa calculada" htmlFor="st-base">
          <Select id="st-base" value={v.penaltyBase} onChange={set("penaltyBase")}>
            <option value="PARCELA">Sobre a parcela atrasada</option>
            <option value="SALDO">Sobre o saldo que falta pagar</option>
          </Select>
        </Field>
        <Field label="Prazo para informar o atraso (dias corridos)" htmlFor="st-days"><Input id="st-days" inputMode="numeric" value={v.reportDays} onChange={set("reportDays")} /></Field>
        {clients.length > 1 ? (
          <Field label="Cliente" htmlFor="st-client">
            <Select id="st-client" value={v.clientId} onChange={set("clientId")}>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
        ) : null}
        <Field label="Quem acompanha" htmlFor="st-owner">
          <Select id="st-owner" value={v.responsibleId} onChange={set("responsibleId")}>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
        </Field>
        {canFee ? <Field label="Honorários sobre cada parcela (%)" htmlFor="st-fee"><Input id="st-fee" inputMode="decimal" value={v.feePercent} onChange={set("feePercent")} /></Field> : null}
      </div>
      {canFee && v.feePercent ? <p className="text-xs text-muted">Entram no Financeiro como honorários a receber, um por parcela. Valem as cobranças automáticas de honorários que o escritório já tiver ligado.</p> : null}
      <Field label="Observação (opcional)" htmlFor="st-notes"><Textarea id="st-notes" rows={2} maxLength={1000} value={v.notes} onChange={set("notes")} /></Field>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex gap-2">
        <Button type="submit" loading={pending} disabled={!rows.length}>Salvar e vigiar</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
      </div>
    </form>
  );
}

export function InstallmentPayment({ id, number, paid, today }: { id: string; number: number; paid: boolean; today: string }) {
  const router = useRouter();
  const [date, setDate] = React.useState(today);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const run = (paidOn: string | null) => start(async () => {
    setError(null);
    const r = await setInstallmentPaidAction(id, paidOn).catch(() => null);
    if (!r?.ok) return setError(r?.message ?? "Não foi possível salvar.");
    router.refresh();
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {paid ? (
        <Button size="sm" variant="ghost" loading={pending} onClick={() => run(null)}>Desfazer baixa</Button>
      ) : (
        <>
          <Input type="date" className="w-40" max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-label={`Data em que a parcela ${number} foi paga`} />
          <Button size="sm" variant="secondary" loading={pending} disabled={!date} onClick={() => run(date)}>Dar baixa</Button>
        </>
      )}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

export function CopyFacts({ text }: { text: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-primary-text">Quadro do atraso para a petição</summary>
      <pre className="mt-2 whitespace-pre-wrap rounded-md border border-border p-3 text-xs" data-testid="settlement-facts">{text}</pre>
      <Button size="sm" variant="secondary" className="mt-2" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}>{done ? "Copiado" : "Copiar"}</Button>
    </details>
  );
}

export function CancelSettlement({ id }: { id: string }) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <div>
      <Button
        size="sm"
        variant="ghost"
        loading={pending}
        onClick={() => {
          if (!window.confirm("Encerrar a vigilância deste acordo? As tarefas em aberto saem da lista. Lançamentos de honorários continuam no Financeiro.")) return;
          start(async () => {
            const r = await cancelSettlementAction(id).catch(() => null);
            if (!r?.ok) return setError(r?.message ?? "Não foi possível encerrar.");
            router.refresh();
          });
        }}
      >
        Encerrar acordo
      </Button>
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
