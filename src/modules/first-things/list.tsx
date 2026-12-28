"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatYmd } from "@/lib/dates/ymd";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import type { FirstThing } from "@/server/services/first-things.service";
import { completeFirstThingAction, postponeTaskAction, undoCompleteFirstThingAction, undoPostponeTaskAction } from "./actions";

type Toast = { text: string; undo?: () => Promise<ActionState<unknown>> };

export function FirstThingsList({ items, today, empty }: { items: FirstThing[]; today: string; empty: string }) {
  const router = useRouter();
  const [toast, setToast] = React.useState<Toast | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  React.useEffect(() => {
    if (!toast || pending) return;
    const t = setTimeout(() => setToast(null), 10_000);
    return () => clearTimeout(t);
  }, [toast, pending]);

  const run = <T,>(action: () => Promise<ActionState<T>>, after: (data: T | undefined) => Toast | null) =>
    start(async () => {
      const r = await safeAction(action);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else {
        setError(null);
        setConfirming(null);
        setToast(after(r.data));
      }
      router.refresh();
    });
  const complete = (i: FirstThing) =>
    run(() => completeFirstThingAction(i.kind, i.id), () => ({ text: `“${i.title}” concluído.`, undo: () => undoCompleteFirstThingAction(i.kind, i.id, i.previousStatus) }));
  const postpone = (i: FirstThing) =>
    run(() => postponeTaskAction(i.id), (data) => ({ text: `“${i.title}” ficou para amanhã.`, undo: data?.previous ? () => undoPostponeTaskAction(i.id, data.previous) : undefined }));

  return (
    <>
      {error ? <div className="mt-2"><Alert tone="error">{error}</Alert></div> : null}
      {items.length ? (
        <ul className="mt-2" data-testid="first-things">
          {items.map((i) => {
            const late = i.due < today;
            const key = `${i.kind}-${i.id}`;
            return (
              <li key={key} className="flex flex-wrap items-center gap-3 border-t border-border/70 py-3">
                {i.canComplete ? (
                  <button type="button" disabled={pending} aria-label={`Concluir: ${i.title}`} title="Concluir"
                    // prazo legal só sai da lista depois de confirmado
                    onClick={() => (i.kind === "deadline" ? setConfirming(key) : complete(i))}
                    className="group flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border hover:border-primary disabled:opacity-50">
                    <Check className="h-3 w-3 opacity-0 group-hover:opacity-100" aria-hidden />
                  </button>
                ) : <span className="h-5 w-5 shrink-0" aria-hidden />}
                <Link href={i.kind === "deadline" ? `/prazos/${i.id}` : `/tarefas/${i.id}`} className="flex min-w-0 flex-1 basis-52 items-center gap-3 hover:text-primary-text">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${late ? "bg-danger" : i.due === today ? "bg-warning" : "bg-success"}`} aria-hidden />
                  <span className="min-w-0"><span className="block truncate text-sm font-medium">{i.title}</span><span className="block truncate text-xs text-muted">{i.sub}</span></span>
                  <span className="ml-auto shrink-0 rounded-lg bg-surface-2 px-2.5 py-1 text-xs">{late ? "Vencido · " : ""}{formatYmd(i.due)}</span>
                </Link>
                {i.canPostpone ? <Button type="button" variant="ghost" size="sm" className="ml-auto" disabled={pending} onClick={() => postpone(i)}>Adiar para amanhã</Button> : null}
                {confirming === key ? (
                  <span className="flex w-full flex-wrap items-center gap-2 pl-8 text-xs" role="group" aria-label="Confirmar cumprimento">
                    <span>Marcar este prazo como cumprido?</span>
                    <Button type="button" size="sm" loading={pending} onClick={() => complete(i)}>Confirmar</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(null)}>Cancelar</Button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : <p className="mt-3 text-sm text-muted">{empty}</p>}
      <div aria-live="polite">
        {toast ? (
          <div data-testid="first-things-toast" className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
            <span className="min-w-0 truncate">{toast.text}</span>
            {toast.undo ? <Button type="button" size="sm" variant="secondary" loading={pending} onClick={() => run(toast.undo!, () => ({ text: "Desfeito." }))}>Desfazer</Button> : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
