"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatYmd } from "@/lib/dates/ymd";
import { safeAction } from "@/lib/safe-action";
import { validateDeadlineAction } from "./actions";

/** "Conferir" na lista de prazos: painel lateral com data, contagem e a validação, sem sair da lista. */
export function DeadlineCheckDrawer({ id, title, dueDate, caseTitle, counting, note }: { id: string; title: string; dueDate: string; caseTitle: string; counting: string | null; note: string | null }) {
  const router = useRouter();
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [checked, setChecked] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const close = () => { ref.current?.close(); setChecked(false); setError(null); };
  const validate = () => start(async () => {
    setError(null);
    const res = await safeAction(() => validateDeadlineAction(id), "Não foi possível confirmar a validação: a conexão falhou. Considere que o prazo NÃO foi validado, verifique a internet e clique de novo.");
    if (!res.ok) return setError(res.message ?? "Não foi possível validar o prazo.");
    close();
    router.refresh();
  });
  return (
    <>
      <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => ref.current?.showModal()}>Conferir</Button>
      <dialog ref={ref} aria-labelledby={titleId} className="m-0 ml-auto h-dvh max-h-dvh w-[min(420px,100vw)] overflow-y-auto whitespace-normal border-l border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50">
        <div className="space-y-4 p-5 text-sm">
          <div className="flex items-start justify-between gap-3">
            <h2 id={titleId} className="text-lg font-semibold">{title}</h2>
            <button type="button" aria-label="Fechar" onClick={close} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
          </div>
          <dl className="space-y-2">
            <div><dt className="text-xs text-muted">Data fatal</dt><dd className="text-2xl font-semibold">{formatYmd(dueDate)}</dd></div>
            <div><dt className="text-xs text-muted">Processo</dt><dd>{caseTitle}</dd></div>
            <div><dt className="text-xs text-muted">Contagem</dt><dd>{counting ?? "Não registrada neste prazo — confira a data por fora."}</dd></div>
            {note ? <div><dt className="text-xs text-muted">Memória do cálculo</dt><dd className="whitespace-pre-wrap text-muted">{note}</dd></div> : null}
          </dl>
          {error ? <Alert tone="error">{error}</Alert> : null}
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            Conferi a data e a contagem
          </label>
          <p className="text-xs text-muted">A validação não pode ser desfeita.</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button loading={pending} disabled={!checked} onClick={validate}>Validar</Button>
            <Link href={`/prazos/${id}`} className="text-primary-text hover:underline">Abrir prazo</Link>
          </div>
        </div>
      </dialog>
    </>
  );
}
