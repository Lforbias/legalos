"use client";

import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { confirmDiscard } from "@/components/forms/leave-guard";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ActivityFormType } from "./activity-types";
import { DeadlineForm } from "@/modules/deadlines/deadline-form";
import { EMPTY_DEADLINE } from "@/modules/deadlines/schemas";
import { EMPTY_TASK } from "@/modules/tasks/schemas";
import { TaskForm } from "@/modules/tasks/task-form";
import type { PickerLabel } from "@/modules/tasks/label-picker";
import { EventForm } from "./event-form";
import { EMPTY_EVENT, EVENT_KINDS, suggestedSlot } from "./schemas";

const LABEL = { tarefa: "Tarefa", prazo: "Prazo", audiencia: "Audiência", evento: "Reunião ou evento" } as const satisfies Record<ActivityFormType, string>;

export type ActivityData = {
  types: ActivityFormType[];
  /** Na página do processo: a atividade já nasce ligada a ele. */
  kase?: { id: string; title: string; number: string | null };
  client?: { id: string; name: string } | null;
  /** Fora do processo: processos para escolher, e o dia selecionado no calendário. */
  cases?: { id: string; title: string; number: string | null; client?: { id: string; name: string } | null }[];
  date?: string;
  /** Título já preenchido na tarefa ou no prazo (ex.: a partir de um andamento). */
  title?: string;
  members: { id: string; name: string }[];
  /** Etiquetas do escritório, para buscar e marcar na tarefa nova. */
  labels: PickerLabel[];
  userId: string;
  today: string;
  /** Tarefa criada a partir de uma intimação. */
  notice?: { id: string; title: string; fromFunc: boolean };
};

/** Janela "Nova atividade" sobre a própria página: salva, fecha e a lista atualiza. */
export function ActivityDialog({ types, kase, client = null, cases: options = [], date = "", title = "", members, labels, userId, today, notice, onClosed }: ActivityData & { onClosed: () => void }) {
  const router = useRouter();
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [type, setType] = React.useState<ActivityFormType>(types[0]!);
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  const typed = React.useRef(false);
  const markTyped = () => { typed.current = true; };
  const onClose = (saved: boolean) => {
    confirmDiscard(!saved && typed.current, () => {
      ref.current?.close();
      if (saved) router.refresh();
    });
  };
  const link = { caseId: kase?.id ?? "", clientId: client?.id ?? "" };
  const cases = kase ? [{ ...kase, client }] : options;

  // clicar fora não fecha; Esc, X e Cancelar perguntam antes de descartar o que foi digitado
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClosed} onInput={markTyped} onChange={markTyped}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); onClose(false); } }}
      onCancel={(e) => { e.preventDefault(); onClose(false); }} className="m-auto max-h-[calc(100dvh-24px)] w-[min(760px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50">
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold">Nova atividade</h2>
          <button type="button" aria-label="Fechar" onClick={() => onClose(false)} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
        </div>
        {types.length > 1 ? (
          <div role="group" aria-label="Tipo de atividade" className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-surface p-1">
            {types.map((t) => <button key={t} type="button" aria-pressed={type === t} onClick={() => setType(t)} className={cn("cursor-pointer rounded-md px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-primary", type === t ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{LABEL[t]}</button>)}
          </div>
        ) : null}
        {type === "tarefa" ? (
          <TaskForm noticeId={notice?.id} noticeFromFunc={notice?.fromFunc} initial={{ ...EMPTY_TASK, ...link, assigneeId: userId, dueDate: date, title: notice ? `Providência: ${notice.title}`.slice(0, 200) : title }} initialClientLabel={client?.name} members={members} cases={cases} labels={labels} onClose={onClose} />
        ) : type === "prazo" ? (
          // a data de hoje é o padrão do calendário, não uma escolha: não vira data fatal sozinha
          <DeadlineForm initial={{ ...EMPTY_DEADLINE, caseId: link.caseId, title, responsibleId: userId, dueDate: date === today ? "" : date }} members={members} cases={cases} lockCase={Boolean(kase)} onClose={onClose} />
        ) : (
          <EventForm
            key={type}
            kinds={type === "audiencia" ? ["HEARING"] : EVENT_KINDS.filter((k) => k !== "HEARING")}
            initial={{ ...EMPTY_EVENT, ...link, ...suggestedSlot({ date, today, hour: new Date().getHours() }), kind: type === "audiencia" ? "HEARING" : "MEETING", assigneeId: userId }}
            initialClientLabel={client?.name}
            members={members}
            cases={cases}
            onClose={onClose}
          />
        )}
      </div>
    </dialog>
  );
}

/** Botão que abre a janela. */
export function NewActivityDialog({ label = "Nova atividade", variant, size, plus = false, ...data }: ActivityData & { label?: string; variant?: "secondary"; size?: "sm"; plus?: boolean }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant={variant} size={size} aria-haspopup="dialog" onClick={() => setOpen(true)}>{plus ? <Plus className="h-4 w-4" aria-hidden /> : null} {label}</Button>
      {open ? <ActivityDialog {...data} onClosed={() => setOpen(false)} /> : null}
    </>
  );
}
