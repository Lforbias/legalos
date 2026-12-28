"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { formatMoneyBR } from "@/lib/validation/money";
import { quickSettleAction, reversePaymentAction } from "./actions";

type Toast = { text: string; error?: boolean; undo?: { paymentId: string; entryId: string } };
const ToastContext = React.createContext<(t: Toast) => void>(() => {});

/** O aviso mora acima da lista: o lançamento quitado sai de "Em aberto" e o "Desfazer" precisa continuar na tela. */
export function QuickSettleProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [toast, setToast] = React.useState<Toast | null>(null);
  const [pending, start] = React.useTransition();
  React.useEffect(() => {
    if (!toast || pending) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 10_000 : 6_000);
    return () => clearTimeout(t);
  }, [toast, pending]);
  const undo = (u: NonNullable<Toast["undo"]>) =>
    start(async () => {
      const r = await safeAction(() => reversePaymentAction(u.paymentId, u.entryId, "Desfeito logo após o registro"));
      setToast(r.ok ? { text: "Baixa desfeita." } : { text: r.message ?? "Não foi possível desfazer.", error: true });
      router.refresh();
    });
  return (
    <ToastContext.Provider value={setToast}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[70] flex justify-center px-3 print:hidden">
        {toast ? (
          <div data-testid="settle-toast" className={`pointer-events-auto flex items-center gap-3 rounded-lg border bg-surface px-4 py-2 text-sm font-medium shadow-lg ${toast.error ? "border-danger/40 text-danger" : "border-border"}`}>
            <span>{toast.text}</span>
            {toast.undo ? <Button type="button" size="sm" variant="secondary" loading={pending} onClick={() => undo(toast.undo!)}>Desfazer</Button> : null}
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}

/**
 * "Recebi"/"Paguei": um toque quando a conta é certa e a pessoa pode desfazer (`finance:manage`).
 * Sem poder desfazer, ou sem conta definida, pede uma confirmação antes.
 */
export function QuickSettleButton({ entryId, receivable, amount, accounts, accountId, canUndo, description }: {
  entryId: string;
  receivable: boolean;
  amount: string;
  accounts: { id: string; name: string }[];
  accountId: string;
  canUndo: boolean;
  description: string;
}) {
  const router = useRouter();
  const notify = React.useContext(ToastContext);
  const [asking, setAsking] = React.useState(false);
  const [chosen, setChosen] = React.useState(accountId);
  const [pending, start] = React.useTransition();
  const label = receivable ? "Recebi" : "Paguei";

  const settle = () =>
    start(async () => {
      const r = await safeAction(() => quickSettleAction(entryId, chosen || null));
      if (!r.ok || !r.data) {
        notify({ text: Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível registrar.", error: true });
        return;
      }
      setAsking(false);
      notify({ text: `Baixa de ${formatMoneyBR(r.data.amount)} registrada.`, undo: canUndo ? { paymentId: r.data.paymentId, entryId } : undefined });
      router.refresh();
    });

  if (accounts.length === 0) return null;
  if (!asking) {
    return (
      <Button type="button" size="sm" variant="secondary" loading={pending} aria-label={`${label}: ${description}`} onClick={() => (canUndo && chosen ? settle() : setAsking(true))}>
        {label}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="settle-confirm">
      <span className="text-xs text-muted">{formatMoneyBR(amount)} hoje em</span>
      <Select aria-label="Conta" value={chosen} onChange={(e) => setChosen(e.target.value)} className="h-8 w-40">
        <option value="">Escolha a conta</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
      <Button type="button" size="sm" loading={pending} disabled={!chosen} onClick={settle}>Confirmar</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancelar</Button>
    </span>
  );
}
