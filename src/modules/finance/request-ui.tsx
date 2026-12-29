"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { actOnFinanceRequestAction, attachRequestDocumentAction, createFinanceRequestAction, launchFinanceRequestAction, linkRequestEntryAction } from "./request-actions";

type Opt = { id: string; name: string };
type Result = { ok: boolean; message?: string; data?: unknown };

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [msg, setMsg] = React.useState<{ tone: "error" | "success" | "warning"; text: string } | null>(null);
  const run = (fn: () => Promise<Result>, done?: (data: unknown) => void) =>
    start(async () => {
      setMsg(null);
      const r = await safeAction(fn);
      if (!r.ok) return setMsg({ tone: "error", text: r.message ?? "Não foi possível salvar." });
      done?.(r.data);
      router.refresh();
    });
  return { pending, msg, setMsg, run, router };
}

export type RequestInitial = { clientId: string; caseId: string; feeContractId: string; title: string };

export function NewRequestForm({ initial, clients, cases, people }: { initial: RequestInitial; clients: Opt[] | null; cases: Opt[]; people: Opt[] }) {
  const [v, setV] = React.useState({ ...initial, conditions: "", urgent: false, dueOn: "", amount: "", downPayment: "", installments: "", firstDue: "", commissionUserId: "", commissionPercent: "" });
  const { pending, msg, run, router } = useRun();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => createFinanceRequestAction(v), (d) => router.push(`/financeiro/solicitacoes/${(d as { id: string }).id}`)); }}>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {clients ? (
          <Field label="Cliente" htmlFor="sol-client" hint="Se escolher um processo, pode deixar em branco.">
            <Select id="sol-client" value={v.clientId} onChange={set("clientId")}><option value="">Do processo</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
        ) : null}
        <Field label="Processo" htmlFor="sol-case">
          <Select id="sol-case" value={v.caseId} onChange={set("caseId")}><option value="">Sem processo</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
      </div>
      <Field label="Título" htmlFor="sol-title" required><Input id="sol-title" value={v.title} onChange={set("title")} maxLength={160} placeholder="Honorários da ação trabalhista" /></Field>
      <Field label="O que foi combinado" htmlFor="sol-cond" required hint="Escreva como falaria para o financeiro.">
        <Textarea id="sol-cond" rows={5} value={v.conditions} onChange={set("conditions")} maxLength={4000} placeholder="Entrada de R$ 1.000 hoje e o restante em 5 parcelas, todo dia 10." />
      </Field>
      <details open>
        <summary className="cursor-pointer text-sm font-medium">Valores, prazo e comissão (opcional, adianta o lançamento)</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Valor total" htmlFor="sol-amount"><Input id="sol-amount" inputMode="decimal" value={v.amount} onChange={set("amount")} /></Field>
          <Field label="Entrada" htmlFor="sol-down"><Input id="sol-down" inputMode="decimal" value={v.downPayment} onChange={set("downPayment")} /></Field>
          <Field label="Parcelas do restante" htmlFor="sol-n"><Input id="sol-n" type="number" min={1} max={120} value={v.installments} onChange={set("installments")} /></Field>
          <Field label="1º vencimento" htmlFor="sol-first"><Input id="sol-first" type="date" value={v.firstDue} onChange={set("firstDue")} /></Field>
          <Field label="Comissão para" htmlFor="sol-person"><Select id="sol-person" value={v.commissionUserId} onChange={set("commissionUserId")}><option value="">Ninguém</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label="Comissão (%)" htmlFor="sol-pct"><Input id="sol-pct" inputMode="decimal" value={v.commissionPercent} onChange={set("commissionPercent")} /></Field>
          <Field label="Lançar até" htmlFor="sol-due"><Input id="sol-due" type="date" value={v.dueOn} onChange={set("dueOn")} /></Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={v.urgent} onChange={(e) => setV((x) => ({ ...x, urgent: e.target.checked }))} /> Urgente</label>
        </div>
      </details>
      <Button type="submit" loading={pending}>Enviar ao Financeiro</Button>
    </form>
  );
}

export function LaunchForm({ requestId, initial, accounts }: { requestId: string; initial: { total: string; downPayment: string; downDue: string; installments: string; firstDue: string }; accounts: Opt[] }) {
  const [v, setV] = React.useState({ ...initial, accountId: accounts.length === 1 ? accounts[0]!.id : "" });
  const { pending, msg, setMsg, run } = useRun();
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => launchFinanceRequestAction(requestId, v), (d) => { if ((d as { commissionPending: boolean }).commissionPending) setMsg({ tone: "warning", text: "Lançado. A comissão pedida precisa ser definida por quem administra o financeiro, em cada lançamento." }); }); }}>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Valor total" htmlFor="lan-total" required><Input id="lan-total" inputMode="decimal" value={v.total} onChange={set("total")} /></Field>
        <Field label="Entrada" htmlFor="lan-down"><Input id="lan-down" inputMode="decimal" value={v.downPayment} onChange={set("downPayment")} /></Field>
        <Field label="Vencimento da entrada" htmlFor="lan-downdue"><Input id="lan-downdue" type="date" value={v.downDue} onChange={set("downDue")} /></Field>
        <Field label="Parcelas do restante" htmlFor="lan-n"><Input id="lan-n" type="number" min={1} max={120} value={v.installments} onChange={set("installments")} /></Field>
        <Field label="1º vencimento" htmlFor="lan-first"><Input id="lan-first" type="date" value={v.firstDue} onChange={set("firstDue")} /></Field>
        <Field label="Conta" htmlFor="lan-acc"><Select id="lan-acc" value={v.accountId} onChange={set("accountId")}><option value="">Definir depois</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
      </div>
      <Button type="submit" loading={pending}>Lançar agora</Button>
    </form>
  );
}

export function LinkEntryForm({ requestId, options }: { requestId: string; options: { id: string; label: string }[] }) {
  const [id, setId] = React.useState("");
  const { pending, msg, run } = useRun();
  return (
    <div className="space-y-2">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Lançamento já existente" className="max-w-md" value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Vincular um lançamento que já existe…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
        <Button type="button" variant="secondary" size="sm" disabled={!id} loading={pending} onClick={() => run(() => linkRequestEntryAction(requestId, id), () => setId(""))}>Vincular</Button>
      </div>
    </div>
  );
}

export function AttachDocument({ requestId, documents, current }: { requestId: string; documents: Opt[]; current: string | null }) {
  const { pending, msg, run } = useRun();
  return (
    <div className="space-y-2">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <Select aria-label="Contrato anexado" className="max-w-md" disabled={pending} value={current ?? ""} onChange={(e) => run(() => attachRequestDocumentAction(requestId, e.target.value))}>
        <option value="">Sem contrato anexado</option>
        {documents.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </Select>
    </div>
  );
}

export function RequestConversation({ requestId, status, writer, mine }: { requestId: string; status: string; writer: boolean; mine: boolean }) {
  const [text, setText] = React.useState("");
  const { pending, msg, run } = useRun();
  const act = (action: string) => run(() => actOnFinanceRequestAction(requestId, action, text), () => setText(""));
  const open = status === "PENDING" || status === "RETURNED";
  if (status === "CANCELED" || (!writer && !mine)) return null;
  return (
    <div className="space-y-2">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <Textarea aria-label="Mensagem" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder={writer ? "Dúvida, resposta ou justificativa" : "Sua resposta ou comentário"} />
      <div className="flex flex-wrap gap-2">
        {writer && open ? <Button type="button" size="sm" loading={pending} onClick={() => act("done")}>Concluir</Button> : null}
        {writer && status === "PENDING" ? <Button type="button" size="sm" variant="secondary" loading={pending} onClick={() => act("return")}>Devolver com dúvida</Button> : null}
        {status === "RETURNED" ? <Button type="button" size="sm" variant={writer ? "secondary" : "primary"} loading={pending} onClick={() => act("reply")}>Responder e devolver à fila</Button> : null}
        <Button type="button" size="sm" variant="secondary" loading={pending} onClick={() => act("comment")}>Comentar</Button>
        {open ? <Button type="button" size="sm" variant="ghost" loading={pending} onClick={() => act("cancel")}>Cancelar solicitação</Button> : null}
      </div>
    </div>
  );
}
