"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { ActionButton } from "@/components/ui/action-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { formatMoneyBR } from "@/lib/validation/money";
import { ReasonAction } from "./reason-action";
import {
  approveConfidentAction, approveReviewAction, closePeriodAction, createLedgerAccountAction, dismissReviewAction, rejectReviewAction, reopenPeriodAction, runRoutineAction,
  setCategoryLedgerAccountAction, thirdPartyReceiveAction, thirdPartyRetainFeeAction, thirdPartyReverseAction, thirdPartyTransferAction,
} from "./books-actions";
import { LEDGER_TYPE_LABEL, ledgerAccountSchema, reopenSchema, retainFeeSchema, thirdPartySchema, type LedgerAccountInput, type RetainFeeFormInput, type ThirdPartyFormInput } from "./books-schemas";

type Opt = { id: string; name: string };

// ------------------------------------------------------------------ rotina

export function RoutineButtons({ canWrite }: { canWrite: boolean }) {
  const [last, setLast] = React.useState<string | null>(null);
  if (!canWrite) return null;
  const run = (cadence: "DAILY" | "WEEKLY" | "MONTHLY", label: string) => (
    <ActionButton
      key={cadence}
      label={label}
      variant={cadence === "DAILY" ? "primary" : "secondary"}
      size="sm"
      action={() => runRoutineAction(cadence)}
      onDone={(res) => {
        const d = res.data as { createdTotal: number; autoResolved: number } | undefined;
        setLast(res.ok && d ? `${d.createdTotal} novo(s) apontamento(s); ${d.autoResolved} resolvido(s) sozinho(s).` : null);
      }}
    />
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {run("DAILY", "Rodar rotina diária")}
      {run("WEEKLY", "Semanal")}
      {run("MONTHLY", "Mensal")}
      {last ? <span role="status" className="text-xs text-muted">{last}</span> : null}
    </div>
  );
}

export function ApproveConfidentButton({ count }: { count: number }) {
  if (!count) return null;
  return <ActionButton label={`Aprovar os ${count} de alta confiança`} variant="secondary" size="sm" action={approveConfidentAction} />;
}

// ------------------------------------------------------------------ fila de revisão

export type ReviewRow = {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  confidence: number | null;
  amount: string | null;
  suggestion: Record<string, unknown> | null;
  createdAt: string;
};

const confTone = (c: number | null) => (c === null ? "neutral" : c >= 85 ? "success" : c >= 60 ? "info" : "warning");

function ReviewCard({ item, categories, clients, canWrite }: { item: ReviewRow; categories: Opt[]; clients: Opt[]; canWrite: boolean }) {
  const router = useRouter();
  const s = (item.suggestion ?? {}) as Record<string, string | number | boolean | null | undefined>;
  const [categoryId, setCategoryId] = React.useState<string>((s.categoryId as string) ?? "");
  const [clientId, setClientId] = React.useState<string>((s.clientId as string) ?? "");
  const [nfse, setNfse] = React.useState("");
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  const act = (fn: () => Promise<{ ok: boolean; message?: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      router.refresh();
    });
  const approve = (extra: Record<string, string> = {}) => act(() => approveReviewAction(item.id, { categoryId, clientId, ...extra }));
  const dismiss = (label?: string) => act(() => dismissReviewAction(item.id, label));

  const needsCategory = item.kind === "MISSING_LINK" ? Boolean(s.needsCategory) : item.kind === "CLASSIFY_STATEMENT_LINE" && s.type === "CREATE";
  const needsClient = item.kind === "MISSING_LINK" ? Boolean(s.needsClient) : item.kind === "CLASSIFY_STATEMENT_LINE" && s.type === "CREATE" && s.kind === "RECEIVABLE";

  return (
    <li className="space-y-3 px-5 py-4" data-testid="review-item">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{item.title}</p>
          {item.detail ? <p className="mt-0.5 text-xs text-muted">{item.detail}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          {item.amount ? <span className="text-sm font-medium tabular-nums">{formatMoneyBR(item.amount)}</span> : null}
          {item.confidence !== null ? <Badge tone={confTone(item.confidence)}>{item.confidence}% de confiança</Badge> : null}
        </div>
      </div>
      {typeof s.reason === "string" && s.reason ? <p className="text-xs text-muted">Por quê: {s.reason}</p> : null}
      {item.kind === "OVERDUE_RECEIVABLE" && typeof s.message === "string" ? (
        <div className="space-y-1.5">
          <Textarea readOnly value={s.message} rows={3} aria-label="Texto de cobrança sugerido" className="text-xs" />
          <Button variant="ghost" size="sm" onClick={() => { void navigator.clipboard?.writeText(String(s.message)); setCopied(true); }}>{copied ? "Copiado" : "Copiar texto"}</Button>
        </div>
      ) : null}
      {item.kind === "CASH_RISK" ? (
        <p className="text-xs text-muted">Saldo hoje {formatMoneyBR(String(s.startBalance ?? "0"))}; ponto mais baixo {formatMoneyBR(String(s.minBalance ?? "0"))}{s.minDate ? ` em ${String(s.minDate).slice(8)}/${String(s.minDate).slice(5, 7)}` : ""}.</p>
      ) : null}
      {item.kind === "DUPLICATE_SUSPECT" ? <p className="text-xs text-muted">Aprovar cancela o lançamento mais novo (o outro fica). Só dá certo se ele não tiver baixas.</p> : null}
      {item.kind === "CLASSIFY_STATEMENT_LINE" && s.type === "MATCH" ? <p className="text-xs text-muted">Confirmar dá baixa no título &ldquo;{String(s.entryDescription)}&rdquo; (vence {String(s.entryDue).slice(8)}/{String(s.entryDue).slice(5, 7)}).</p> : null}

      {canWrite && (needsCategory || needsClient || item.kind === "MISSING_NFSE") ? (
        <div className="grid gap-2 sm:grid-cols-3">
          {needsCategory ? (
            <Select aria-label="Categoria" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Categoria…</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          ) : null}
          {needsClient ? (
            <Select aria-label="Cliente" value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">Cliente…</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          ) : null}
          {item.kind === "MISSING_NFSE" ? <Input aria-label="Número da NFS-e" placeholder="Número da NFS-e" value={nfse} onChange={(e) => setNfse(e.target.value)} /> : null}
        </div>
      ) : null}

      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2">
          {item.kind === "PERIOD_BLOCKER" ? (
            <a className="text-sm text-primary-text underline" href={`/financeiro/fechamento?mes=${String(s.month ?? "")}`}>Abrir o fechamento</a>
          ) : (
            <Button size="sm" loading={pending} onClick={() => approve(item.kind === "MISSING_NFSE" ? { nfseNumber: nfse } : {})}>
              {item.kind === "CLASSIFY_STATEMENT_LINE" ? (s.type === "MATCH" ? "Confirmar conciliação" : "Aprovar e lançar") : item.kind === "MISSING_LINK" ? "Salvar" : item.kind === "MISSING_NFSE" ? "Salvar número" : item.kind === "DUPLICATE_SUSPECT" ? "Cancelar o duplicado" : item.kind === "OVERDUE_RECEIVABLE" ? "Marcar como cobrado" : "Estou ciente"}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => dismiss(item.kind === "DUPLICATE_SUSPECT" ? "Não é duplicidade" : undefined)}>
            {item.kind === "DUPLICATE_SUSPECT" ? "Não é duplicado" : "Dispensar"}
          </Button>
          {item.kind === "CLASSIFY_STATEMENT_LINE" ? <Button variant="ghost" size="sm" disabled={pending} onClick={() => act(() => rejectReviewAction(item.id, "Recusado"))}>Recusar</Button> : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </li>
  );
}

export function ReviewList({ items, categories, clients, canWrite, empty }: { items: ReviewRow[]; categories: Opt[]; clients: Opt[]; canWrite: boolean; empty: string }) {
  if (!items.length) return <p className="p-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((i) => <ReviewCard key={i.id} item={i} categories={categories} clients={clients} canWrite={canWrite} />)}
    </ul>
  );
}

// ------------------------------------------------------------------ fechamento

export function ClosePanel({ month, status, canClose, canManage }: { month: string; status: string; canClose: boolean; canManage: boolean }) {
  const router = useRouter();
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  if (!canManage) return <p className="text-xs text-muted">Só quem gerencia o financeiro fecha ou reabre meses.</p>;
  if (status === "CLOSED") {
    return (
      <div className="space-y-2">
        <Field label="Motivo da reabertura" htmlFor="reopen-reason" hint="Fica registrado na auditoria. Meses só são reabertos do mais recente para o mais antigo.">
          <Input id="reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Button
          variant="secondary" size="sm" loading={pending}
          onClick={() => start(async () => {
            setError(null);
            const parsed = reopenSchema.safeParse({ month, reason });
            if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Dados inválidos."); return; }
            const r = await reopenPeriodAction(parsed.data);
            if (!r.ok) setError(r.message ?? "Não foi possível reabrir.");
            else setReason("");
            router.refresh();
          })}
        >
          Reabrir {month.slice(5)}/{month.slice(0, 4)}
        </Button>
        {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Button
        loading={pending} disabled={!canClose}
        onClick={() => start(async () => {
          setError(null);
          const r = await closePeriodAction(month);
          if (!r.ok) setError(r.message ?? "Não foi possível fechar.");
          router.refresh();
        })}
      >
        Fechar {month.slice(5)}/{month.slice(0, 4)}
      </Button>
      {!canClose ? <p className="text-xs text-muted">Resolva os itens que bloqueiam o fechamento.</p> : <p className="text-xs text-muted">Depois de fechado, ninguém altera lançamentos desse mês (nem pelo banco de dados). Correções entram como estorno no mês aberto.</p>}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ dinheiro de terceiros

const TODAY_EMPTY = (today: string) => ({ clientId: "", amount: "", date: today, description: "" });

export function ThirdPartyForms({ clients, accounts, today }: { clients: Opt[]; accounts: Opt[]; today: string }) {
  const [mode, setMode] = React.useState<"receive" | "transfer" | "retain">("receive");
  const router = useRouter();
  const base = useServerForm<ThirdPartyFormInput, unknown>({
    schema: thirdPartySchema,
    defaultValues: TODAY_EMPTY(today),
    action: async (v) => (mode === "receive" ? thirdPartyReceiveAction(v) : thirdPartyTransferAction(v)),
    onSuccess: (_d, f) => { f.reset(TODAY_EMPTY(today)); router.refresh(); },
  });
  const retain = useServerForm<RetainFeeFormInput, unknown>({
    schema: retainFeeSchema,
    defaultValues: { ...TODAY_EMPTY(today), accountId: accounts[0]?.id ?? "" },
    action: async (v) => thirdPartyRetainFeeAction(v),
    onSuccess: (_d, f) => { f.reset({ ...TODAY_EMPTY(today), accountId: accounts[0]?.id ?? "" }); router.refresh(); },
  });
  const active = mode === "retain" ? retain : base;
  const err = (n: keyof ThirdPartyFormInput) => fieldError(active.form as never, n as never);
  const reg = (n: keyof ThirdPartyFormInput) => (active.form as unknown as { register: (n: string) => object }).register(n);
  const tabs: [typeof mode, string][] = [["receive", "Recebi dinheiro do cliente"], ["transfer", "Repassar ao cliente"], ["retain", "Reter honorários"]];
  return (
    <form onSubmit={active.submit} noValidate className="space-y-4 p-5" aria-label="Movimento de terceiros">
      <div role="tablist" className="flex flex-wrap gap-1">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={`rounded-lg border px-3 py-1.5 text-sm ${mode === k ? "border-primary bg-info-bg text-primary-text" : "border-border text-muted hover:text-fg"}`}>{label}</button>
        ))}
      </div>
      {active.message ? <Alert tone="error">{active.message}</Alert> : null}
      <div className="grid gap-3 md:grid-cols-4">
        <Field label="Cliente" htmlFor="tp-client" error={err("clientId")}>
          <Select id="tp-client" {...reg("clientId")}>
            <option value="">Escolha…</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Valor (R$)" htmlFor="tp-amount" error={err("amount")}>
          <Input id="tp-amount" inputMode="decimal" placeholder="0,00" {...reg("amount")} />
        </Field>
        <Field label="Data" htmlFor="tp-date" error={err("date")}>
          <Input id="tp-date" type="date" {...reg("date")} />
        </Field>
        {mode === "retain" ? (
          <Field label="Conta que recebe" htmlFor="tp-account" error={fieldError(retain.form, "accountId")}>
            <Select id="tp-account" {...retain.form.register("accountId")}>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        ) : <div />}
        <div className="md:col-span-3">
          <Field label={mode === "receive" ? "Origem (alvará, depósito judicial, valor do cliente…)" : mode === "transfer" ? "Descrição do repasse" : "Descrição dos honorários retidos"} htmlFor="tp-desc" error={err("description")}>
            <Input id="tp-desc" {...reg("description")} />
          </Field>
        </div>
        <div className="flex items-end"><Button type="submit" loading={active.pending}>Registrar</Button></div>
      </div>
      <p className="text-xs text-muted">
        {mode === "receive" ? "O valor entra na conta de terceiros e na obrigação com o cliente. Não é receita do escritório." : mode === "transfer" ? "Sai da conta de terceiros para o cliente. Não passa do saldo que o escritório guarda para ele." : "Sai da conta de terceiros, entra na conta do escritório e vira honorário recebido (receita)."}
      </p>
    </form>
  );
}

export function ThirdPartyReverseButton({ id }: { id: string }) {
  return <ReasonAction label="Estornar" confirmLabel="Confirmar estorno" placeholder="Motivo do estorno" action={(reason) => thirdPartyReverseAction(id, reason)} />;
}

// ------------------------------------------------------------------ plano de contas

export function LedgerAccountForm() {
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<LedgerAccountInput, unknown>({
    schema: ledgerAccountSchema,
    defaultValues: { code: "", name: "", type: "EXPENSE" },
    action: async (v) => createLedgerAccountAction(v),
    onSuccess: (_d, f) => { f.reset({ code: "", name: "", type: "EXPENSE" }); router.refresh(); },
  });
  return (
    <form onSubmit={submit} noValidate className="grid gap-3 border-t border-border p-4 md:grid-cols-4" aria-label="Nova conta contábil">
      {message ? <div className="md:col-span-4"><Alert tone="error">{message}</Alert></div> : null}
      <Field label="Código" htmlFor="la-code" error={fieldError(form, "code")} hint="Ex.: 5.1.20 (dentro de 5.1)"><Input id="la-code" {...form.register("code")} /></Field>
      <Field label="Nome" htmlFor="la-name" error={fieldError(form, "name")}><Input id="la-name" {...form.register("name")} /></Field>
      <Field label="Tipo" htmlFor="la-type" error={fieldError(form, "type")}>
        <Select id="la-type" {...form.register("type")}>
          {Object.entries(LEDGER_TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
      </Field>
      <div className="flex items-end"><Button type="submit" loading={pending}>Criar conta</Button></div>
    </form>
  );
}

export function CategoryMapRow({ categoryId, name, ledgerAccountId, options, canManage }: { categoryId: string; name: string; ledgerAccountId: string | null; options: { id: string; label: string }[]; canManage: boolean }) {
  const router = useRouter();
  const [value, setValue] = React.useState(ledgerAccountId ?? "");
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
      <span className="text-sm font-medium">{name}</span>
      <span className="flex items-center gap-2">
        <Select aria-label={`Conta contábil de ${name}`} value={value} disabled={!canManage || pending} className="w-64" onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          start(async () => {
            setError(null);
            const r = await setCategoryLedgerAccountAction(categoryId, next);
            if (!r.ok) { setError(r.message ?? "Não foi possível salvar."); setValue(ledgerAccountId ?? ""); }
            router.refresh();
          });
        }}>
          <option value="">Automático (pelo nome)</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
        {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
      </span>
    </li>
  );
}
