"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { formatYmd } from "@/lib/dates/ymd";
import type { ConflictQuery, ScheduleConflict } from "@/server/services/schedule-conflict.service";
import { scheduleConflictsAction } from "./actions";

/**
 * Antes de salvar: mostra o que já existe no horário e pergunta se quer marcar assim mesmo.
 * `confirm` devolve false só quando a pessoa escolhe voltar; se a consulta falhar, o salvamento segue.
 */
export function useConflictCheck() {
  const [open, setOpen] = React.useState<{ items: ScheduleConflict[]; answer: (ok: boolean) => void } | null>(null);
  const busy = React.useRef(false);
  const confirm = React.useCallback(async (query: ConflictQuery) => {
    if (query.allDay || !query.startTime || !query.date || !query.userIds.length && !query.eventId) return true;
    // segundo clique enquanto a consulta ou a pergunta está aberta não salva de novo
    if (busy.current) return false;
    busy.current = true;
    try {
      const res = await scheduleConflictsAction(query).catch(() => null);
      const items = res?.ok ? res.data ?? [] : [];
      if (!items.length) return true;
      return await new Promise<boolean>((answer) => setOpen({ items, answer }));
    } finally {
      busy.current = false;
    }
  }, []);
  const answer = (ok: boolean) => {
    open?.answer(ok);
    setOpen(null);
  };
  const dialog = open ? <ConflictDialog items={open.items} onAnswer={answer} /> : null;
  return { confirm, dialog };
}

function ConflictDialog({ items, onAnswer }: { items: ScheduleConflict[]; onAnswer: (ok: boolean) => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid="schedule-conflict"
      // Esc = voltar. Não deixa o fechamento chegar à janela "Nova atividade", que pode estar por baixo.
      onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onAnswer(false); }}
      onClose={(e) => { e.stopPropagation(); onAnswer(false); }}
      // a janela do Cowork fecha com Esc ouvindo a página inteira: não deixa a tecla chegar lá
      onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(480px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50"
    >
      <div className="space-y-4 p-4 sm:p-5">
        <h2 id={titleId} className="text-lg font-semibold">Já existe compromisso nesse horário</h2>
        <ul className="space-y-2">
          {items.map((c, i) => (
            <li key={c.id ?? i} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
              <p className="break-words font-medium">
                {c.id ? <a href={`/agenda/${c.id}`} target="_blank" rel="noreferrer" className="underline underline-offset-4">{c.title}</a> : "Compromisso reservado (processo sigiloso)"}
              </p>
              <p className="mt-0.5 break-words text-xs text-muted">{formatYmd(c.date)}, {c.startTime}{c.endTime ? ` às ${c.endTime}` : ""} · {c.people.join(", ")}</p>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted">Quer marcar assim mesmo?</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onAnswer(true)}>Marcar assim mesmo</Button>
          <Button variant="ghost" onClick={() => onAnswer(false)}>Voltar</Button>
        </div>
      </div>
    </dialog>
  );
}
