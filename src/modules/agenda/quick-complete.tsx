"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Completion } from "@/server/services/quick-complete.service";
import { completeActivityAction, undoCompletionAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

type Toast = { message: string; undo?: Completion; error?: boolean; retry?: () => void };
const Ctx = React.createContext<{ show: (t: Toast | null) => void } | null>(null);

/** Guarda o aviso com "Desfazer" fora das linhas: o item concluído sai da lista, o aviso fica. */
export function QuickCompleteProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [toast, show] = React.useState<Toast | null>(null);
  const [pending, start] = React.useTransition();
  const undo = (completion: Completion): void =>
    start(async () => {
      const res = await safeAction(() => undoCompletionAction(completion), "Falha de conexão: não foi possível confirmar se a conclusão foi desfeita.");
      show(res.ok ? { message: "Conclusão desfeita." } : { message: res.message ?? "Não foi possível desfazer.", error: true, retry: res.offline ? () => undo(completion) : undefined });
      if (!res.offline) router.refresh();
    });
  return (
    <Ctx.Provider value={React.useMemo(() => ({ show }), [])}>
      {children}
      {toast ? (
        <div role={toast.error ? "alert" : "status"} data-testid="quick-complete-toast" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm shadow-lg">
          <span className={toast.error ? "min-w-0 flex-1 text-danger" : "min-w-0 flex-1 truncate"}>{toast.message}</span>
          {toast.retry ? <Button size="sm" variant="secondary" loading={pending} onClick={toast.retry}>Tentar de novo</Button> : null}
          {toast.undo ? <Button size="sm" variant="secondary" loading={pending} onClick={() => undo(toast.undo!)}>Desfazer</Button> : null}
          <Button size="sm" variant="ghost" onClick={() => show(null)}>Fechar</Button>
        </div>
      ) : null}
    </Ctx.Provider>
  );
}

/** Concluir com um clique, sem abrir o item. */
export function QuickComplete({ kind, id, title, size = "row" }: { kind: "TASK" | "EVENT"; id: string; title: string; size?: "row" | "chip" | "button" }) {
  const router = useRouter();
  const toast = React.useContext(Ctx);
  const [pending, start] = React.useTransition();
  const complete = (): void =>
    start(async () => {
      // no botão da tela da tarefa há um comentário sendo escrito ao lado: dizer que ele não se perdeu
      const offline = `Não foi possível confirmar a conclusão: a conexão falhou.${size === "button" ? " O que você digitou continua aqui." : ""}`;
      const res = await safeAction(() => completeActivityAction(kind, id), offline);
      toast?.show(res.ok && res.data ? { message: `Concluído: ${title}`, undo: res.data } : { message: (!res.ok && res.message) || "Não foi possível concluir.", error: true, retry: res.offline ? complete : undefined });
      if (!res.offline) router.refresh();
    });
  if (size === "button") return <Button loading={pending} onClick={complete}><Check className="h-4 w-4" aria-hidden /> Concluir</Button>;
  return (
    <button
      type="button"
      onClick={complete}
      disabled={pending}
      aria-label={`Concluir: ${title}`}
      title="Concluir"
      className={`group inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-surface text-muted hover:border-success hover:bg-success-bg hover:text-success focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60 ${size === "chip" ? "h-4 w-4" : "h-6 w-6"}`}
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Check className={size === "chip" ? "h-2.5 w-2.5" : "h-3.5 w-3.5"} aria-hidden />}
    </button>
  );
}
