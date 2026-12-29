"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { cashflowStatusLabel, paymentStatusTargets, reconcileTargets, type PaymentStatus } from "@/lib/finance/cashflow-status";
import { safeAction } from "@/lib/safe-action";
import { cn } from "@/lib/utils";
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

const reconcileTone = (reconciled: boolean, locked: boolean) =>
  locked ? "border-border bg-surface-2 text-muted"
    : reconciled ? "border-success/40 bg-success-bg text-success"
      : "border-warning/40 bg-warning-bg text-warning";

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
  const canEdit = props.canWrite || props.canManage;
  const targets = canEdit ? paymentStatusTargets(props.status, { canWrite: props.canWrite, canManage: props.canManage, hasPayments: props.hasPayments }) : [];
  const recon = reconcileTargets({ status: props.status, reconciled: props.reconciled, hasPayments: props.hasPayments, canWrite: props.canWrite });
  const reconLocked = recon.length === 0;

  const applyPayment = (target: PaymentStatus) =>
    row.start(async () => {
      row.setError(null);
      const r = await safeAction(() => changeCashflowPaymentStatusAction(props.entryId, target, { amount: row.amount, accountId: row.accountId, reason: row.reason }));
      if (!r.ok) {
        row.setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível alterar a situação.");
        return;
      }
      row.setNext("");
      row.setAmount("");
      row.setReason("");
      router.refresh();
    });

  const applyReconcile = (value: boolean) =>
    row.start(async () => {
      row.setError(null);
      const r = await safeAction(() => changeCashflowReconcileAction(props.entryId, value));
      if (!r.ok) {
        row.setError(r.message ?? "Não foi possível alterar a conciliação.");
        return;
      }
      router.refresh();
    });

  return (
    <div className="grid min-w-48 gap-1.5">
      <Select
        aria-label={`Situação de ${props.description}`}
        data-testid={`status-${props.entryId}`}
        className={cn("h-8 font-medium", paymentTone(props.status, props.overdue))}
        value={row.next || props.status}
        disabled={row.pending || targets.length === 0}
        onChange={(e) => {
          const value = e.target.value as PaymentStatus;
          if (value === props.status) {
            row.setNext("");
            return;
          }
          row.setNext(value);
          row.setError(null);
        }}
      >
        <option value={props.status}>{props.currentLabel}</option>
        {targets.map((status) => <option key={status} value={status}>{cashflowStatusLabel(status, props.kind)}</option>)}
      </Select>
      <Select
        aria-label={`Conciliação de ${props.description}`}
        className={cn("h-8 font-medium", reconcileTone(props.reconciled, reconLocked && !props.reconciled))}
        value={props.reconciled ? "1" : "0"}
        disabled={row.pending || reconLocked}
        onChange={(e) => applyReconcile(e.target.value === "1")}
      >
        <option value="0">Não conciliado</option>
        <option value="1">Conciliado</option>
      </Select>
      {row.next === "PARTIAL" || row.next === "PAID" ? (
        <div className="grid gap-1">
          <Select aria-label="Conta da baixa" className="h-8" value={row.accountId} onChange={(e) => row.setAccountId(e.target.value)}>
            <option value="">Escolha a conta</option>
            {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
          <div className="flex gap-1">
            <Button type="button" size="sm" loading={row.pending} disabled={!row.accountId || (row.next === "PARTIAL" && !row.amount.trim())} onClick={() => applyPayment(row.next as PaymentStatus)}>Confirmar</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { row.setNext(""); row.setAmount(""); }}>Cancelar</Button>
          </div>
        </div>
      ) : null}
      {row.next === "OPEN" || row.next === "CANCELED" ? (
        <div className="grid gap-1">
          <Input aria-label="Motivo" className="h-8" value={row.reason} onChange={(e) => row.setReason(e.target.value)} placeholder={row.next === "OPEN" ? "Motivo do estorno" : "Motivo do cancelamento"} />
          <div className="flex gap-1">
            <Button type="button" size="sm" loading={row.pending} disabled={row.reason.trim().length < 3} onClick={() => applyPayment(row.next as PaymentStatus)}>Confirmar</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => row.setNext("")}>Cancelar</Button>
          </div>
        </div>
      ) : null}
      {row.error ? <p className="text-xs text-danger">{row.error}</p> : null}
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
  if (row.next === "PARTIAL" && canWrite) {
    return (
      <Input
        aria-label={`Valor parcial de ${description}`}
        data-testid={`partial-${entryId}`}
        className="h-8 text-right"
        value={row.amount}
        onChange={(e) => row.setAmount(e.target.value)}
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
