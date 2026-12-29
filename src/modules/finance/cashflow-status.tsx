"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { cashflowStatusLabel, paymentStatusTargets, reconcileTargets, type PaymentStatus } from "@/lib/finance/cashflow-status";
import { safeAction } from "@/lib/safe-action";
import { cn } from "@/lib/utils";
import type { ActionState } from "@/lib/validation/common";
import { formatMoneyBR } from "@/lib/validation/money";
import { changeCashflowPaymentStatusAction, changeCashflowReconcileAction } from "./actions";

type Props = {
  entryId: string;
  description: string;
  kind: "RECEIVABLE" | "PAYABLE";
  status: string;
  currentLabel: string;
  overdue: boolean;
  remaining: string;
  reconciled: boolean;
  hasPayments: boolean;
  canWrite: boolean;
  canManage: boolean;
  accounts: { id: string; name: string }[];
  accountId: string;
};

type RowState = {
  next: PaymentStatus | "";
  setNext: (value: PaymentStatus | "") => void;
  amount: string;
  setAmount: (value: string) => void;
  accountId: string;
  setAccountId: (value: string) => void;
  reason: string;
  setReason: (value: string) => void;
  error: string | null;
  setError: (value: string | null) => void;
  pending: boolean;
  start: React.TransitionStartFunction;
};

const RowContext = React.createContext<RowState | null>(null);

const paymentTone = (status: string, overdue: boolean) =>
  status === "PAID" ? "border-success/40 bg-success-bg text-success"
    : status === "CANCELED" ? "border-border bg-surface-2 text-muted"
      : overdue ? "border-danger/40 bg-danger-bg text-danger"
        : status === "PARTIAL" ? "border-warning/40 bg-warning-bg text-warning"
          : "border-primary/30 bg-info-bg text-primary-text";

const errorId = (entryId: string) => `status-error-${entryId}`;

function useRowState() {
  const ctx = React.useContext(RowContext);
  if (!ctx) throw new Error("CashflowRowState ausente.");
  return ctx;
}

export function CashflowRowState({ accountId, children }: { accountId: string; children: React.ReactNode }) {
  const [next, setNext] = React.useState<PaymentStatus | "">("");
  const [amount, setAmount] = React.useState("");
  const [chosenAccount, setChosenAccount] = React.useState(accountId);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const value = React.useMemo(() => ({
    next, setNext, amount, setAmount, accountId: chosenAccount, setAccountId: setChosenAccount, reason, setReason, error, setError, pending, start,
  }), [next, amount, chosenAccount, reason, error, pending, start]);
  return <RowContext.Provider value={value}>{children}</RowContext.Provider>;
}

export function CashflowStatusFields(props: Props) {
  const router = useRouter();
  const row = useRowState();
  const statusRef = React.useRef<HTMLSelectElement>(null);
  const [unreconciling, setUnreconciling] = React.useState(false);
  const canEdit = props.canWrite || props.canManage;
  const targets = canEdit ? paymentStatusTargets(props.status, { canWrite: props.canWrite, canManage: props.canManage, hasPayments: props.hasPayments }) : [];
  // depois de um refresh o destino escolhido pode ter deixado de valer
  const next = row.next && targets.includes(row.next) ? row.next : "";
  const reconLocked = reconcileTargets({ status: props.status, reconciled: props.reconciled, hasPayments: props.hasPayments, canWrite: props.canWrite }).length === 0;
  const showReconcile = props.hasPayments || props.reconciled;
  const needsReason = next === "OPEN" || next === "CANCELED";
  const reasonOk = row.reason.trim().length >= 3;
  const canSettle = Boolean(row.accountId) && (next !== "PARTIAL" || Boolean(row.amount.trim()));

  const clearDraft = () => {
    row.setNext("");
    row.setAmount("");
    row.setReason("");
    row.setError(null);
    setUnreconciling(false);
  };

  const dismiss = () => {
    clearDraft();
    statusRef.current?.focus();
  };

  const run = (action: () => Promise<ActionState>, fallback: string) =>
    row.start(async () => {
      row.setError(null);
      const r = await safeAction(action);
      if (!r.ok) {
        row.setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? fallback);
        // o estorno de várias baixas pode ter parado no meio: mostra o que ficou gravado
        if (!r.offline) router.refresh();
        return;
      }
      clearDraft();
      router.refresh();
    });

  const applyPayment = (target: PaymentStatus) =>
    run(() => changeCashflowPaymentStatusAction(props.entryId, target, { amount: row.amount, accountId: row.accountId, reason: row.reason }), "Não foi possível alterar a situação.");

  const applyReconcile = (value: boolean) =>
    run(() => changeCashflowReconcileAction(props.entryId, value), "Não foi possível alterar a conciliação.");

  const onEscape = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && !row.pending) dismiss();
  };

  const optionLabel = (status: PaymentStatus) =>
    status === "OPEN" ? "Estornar (voltar a Em aberto)"
      : status === "CANCELED" ? "Cancelar lançamento"
        : cashflowStatusLabel(status, props.kind);

  return (
    <div className="grid w-52 gap-1.5">
      <Select
        ref={statusRef}
        aria-label={`Situação de ${props.description}`}
        aria-describedby={row.error ? errorId(props.entryId) : undefined}
        data-testid={`status-${props.entryId}`}
        className={cn("h-8 px-2.5 font-medium", paymentTone(props.status, props.overdue))}
        value={next || props.status}
        disabled={row.pending || targets.length === 0}
        onChange={(e) => {
          const value = e.target.value as PaymentStatus;
          clearDraft();
          if (value !== props.status) row.setNext(value);
        }}
      >
        <option value={props.status}>{props.currentLabel}</option>
        {targets.map((status) => <option key={status} value={status}>{optionLabel(status)}</option>)}
      </Select>

      {showReconcile ? (
        <label className={cn("flex items-center gap-1.5 text-xs", props.reconciled ? "text-success" : "text-muted")}>
          <input
            type="checkbox"
            aria-label={`Conciliação de ${props.description}`}
            className="h-4 w-4 rounded border-border"
            checked={props.reconciled}
            disabled={row.pending || reconLocked}
            onChange={(e) => {
              const checked = e.target.checked;
              clearDraft();
              if (checked) applyReconcile(true);
              else setUnreconciling(true);
            }}
          />
          {props.reconciled ? "Conciliado" : "Não conciliado"}
        </label>
      ) : null}

      {next === "PARTIAL" || next === "PAID" ? (
        <div role="group" aria-label={`Confirmar baixa de ${props.description}`} className="grid gap-1.5 rounded-md border border-border bg-surface-2 p-2" onKeyDown={onEscape}>
          <p className="text-xs">
            {next === "PAID" ? `Baixar o saldo de ${formatMoneyBR(props.remaining)} com a data de hoje.` : "Informe o valor no campo Parcial, junto do valor do movimento. A baixa fica com a data de hoje."}
          </p>
          <Select aria-label="Conta da baixa" className="h-8 px-2.5" value={row.accountId} disabled={row.pending} onChange={(e) => row.setAccountId(e.target.value)}>
            <option value="">Escolha a conta</option>
            {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
          <div className="flex gap-1">
            <Button type="button" size="sm" autoFocus={next === "PAID"} loading={row.pending} disabled={!canSettle} onClick={() => applyPayment(next)}>Confirmar</Button>
            <Button type="button" size="sm" variant="ghost" disabled={row.pending} onClick={dismiss}>Voltar</Button>
          </div>
        </div>
      ) : null}

      {needsReason ? (
        <div role="group" aria-label={`${next === "OPEN" ? "Confirmar estorno" : "Confirmar cancelamento"} de ${props.description}`} className="grid gap-1.5 rounded-md border border-danger/40 bg-danger-bg p-2" onKeyDown={onEscape}>
          <p className="text-xs font-medium text-danger">
            {next === "OPEN" ? "Estornar todas as baixas? O lançamento volta a Em aberto e deixa de estar conciliado." : "Cancelar este lançamento? Não dá para reabrir depois."}
          </p>
          <Input
            aria-label="Motivo"
            autoFocus
            className="h-8 px-2.5"
            maxLength={500}
            value={row.reason}
            disabled={row.pending}
            onChange={(e) => row.setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && reasonOk && !row.pending) applyPayment(next);
            }}
            placeholder={next === "OPEN" ? "Motivo do estorno" : "Motivo do cancelamento"}
          />
          <p className="text-xs text-muted">Motivo com pelo menos 3 letras.</p>
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="danger" loading={row.pending} disabled={!reasonOk} onClick={() => applyPayment(next)}>Confirmar</Button>
            <Button type="button" size="sm" variant="ghost" disabled={row.pending} onClick={dismiss}>Voltar</Button>
          </div>
        </div>
      ) : null}

      {unreconciling && props.reconciled ? (
        <div role="group" aria-label={`Confirmar desconciliação de ${props.description}`} className="grid gap-1.5 rounded-md border border-danger/40 bg-danger-bg p-2" onKeyDown={onEscape}>
          <p className="text-xs font-medium text-danger">Desfazer a conciliação? A linha do extrato ligada a ela, se houver, volta para pendente.</p>
          <div className="flex gap-1">
            <Button type="button" size="sm" variant="danger" autoFocus loading={row.pending} onClick={() => applyReconcile(false)}>Desconciliar</Button>
            <Button type="button" size="sm" variant="ghost" disabled={row.pending} onClick={dismiss}>Voltar</Button>
          </div>
        </div>
      ) : null}

      {row.error ? <p id={errorId(props.entryId)} role="alert" className="text-xs text-danger">{row.error}</p> : null}
    </div>
  );
}

export function CashflowPartialAmount({ entryId, description, status, kind, paidAmount, remaining, canWrite }: {
  entryId: string;
  description: string;
  status: string;
  kind: "RECEIVABLE" | "PAYABLE";
  paidAmount: string;
  remaining: string;
  canWrite: boolean;
}) {
  const row = useRowState();
  if (row.next === "PARTIAL" && status === "OPEN" && canWrite) {
    return (
      <Input
        aria-label={`Valor parcial de ${description}`}
        data-testid={`partial-${entryId}`}
        aria-describedby={row.error ? errorId(entryId) : undefined}
        aria-invalid={row.error ? true : undefined}
        autoFocus
        inputMode="decimal"
        className="h-8 min-w-28 px-2.5 text-right"
        disabled={row.pending}
        value={row.amount}
        onChange={(e) => {
          row.setAmount(e.target.value);
          row.setError(null);
        }}
        placeholder={`Menor que ${formatMoneyBR(remaining).replace("R$ ", "")}`}
      />
    );
  }
  if (status === "PARTIAL" && paidAmount !== "0.00") {
    return (
      <span data-testid={`partial-${entryId}`} className={kind === "PAYABLE" ? "text-danger" : ""}>
        {kind === "PAYABLE" ? "−" : ""}{formatMoneyBR(paidAmount)}
      </span>
    );
  }
  return <span data-testid={`partial-${entryId}`}>—</span>;
}
