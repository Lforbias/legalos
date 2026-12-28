"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Loader2, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { eventDialogAction } from "./actions";
import { EventForm } from "./event-form";
import { EventSummary } from "./event-summary";
import { eventKindsFor } from "./schemas";

type Data = NonNullable<Awaited<ReturnType<typeof eventDialogAction>>["data"]>;

/** Evento ou audiência numa janela sobre a agenda: conferir, ajustar e concluir sem sair da página. */
function EventDialog({ id, onClosed }: { id: string; onClosed: () => void }) {
  const router = useRouter();
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [data, setData] = React.useState<Data | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
    let alive = true;
    void eventDialogAction(id).then((r) => {
      if (!alive) return;
      if (r.ok && r.data) setData(r.data);
      else setError((!r.ok && r.message) || "Não foi possível abrir o evento.");
    });
    return () => { alive = false; };
  }, [id]);
  const onClose = (saved: boolean) => {
    ref.current?.close();
    if (saved) router.refresh();
  };
  return (
    <dialog ref={ref} aria-labelledby={titleId} onClose={onClosed} className="m-auto max-h-[calc(100dvh-24px)] w-[min(760px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50">
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold">{data?.initial.kind === "HEARING" ? "Audiência" : "Evento"}</h2>
          <button type="button" aria-label="Fechar" onClick={() => onClose(false)} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
        </div>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {!data && !error ? <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Abrindo…</p> : null}
        {data ? (
          <>
            {data.initial.kind === "HEARING" ? <Link href={`/agenda/${id}/audiencia`} className={buttonVariants({ size: "sm" })}>Abrir Modo Audiência</Link> : null}
            {data.pendingResult ? <Link href={`/agenda/${id}/resultado`} className={buttonVariants({ variant: "secondary", size: "sm" })}>Registrar o resultado da audiência</Link> : null}
            {data.editable ? (
              <EventForm eventId={id} kinds={eventKindsFor(data.canHearing)} canComplete={data.open} cases={data.cases} members={data.members} initialClientLabel={data.clientLabel} initial={data.initial} onClose={onClose} />
            ) : (
              <>
                <p className="font-medium">{data.initial.title}</p>
                <EventSummary note={data.initial.kind === "HEARING"} {...data.initial} startTime={data.initial.startTime} caseTitle={data.caseTitle} clientName={data.clientLabel} />
              </>
            )}
          </>
        ) : null}
      </div>
    </dialog>
  );
}

const Ctx = React.createContext<((id: string) => void) | null>(null);

export function EventDialogProvider({ children }: { children: React.ReactNode }) {
  const [id, setId] = React.useState<string | null>(null);
  return (
    <Ctx.Provider value={setId}>
      {children}
      {id ? <EventDialog key={id} id={id} onClosed={() => setId(null)} /> : null}
    </Ctx.Provider>
  );
}

/** Link de um item da agenda: evento e audiência abrem em janela (Ctrl/Cmd+clique ainda abre a página). */
export function ActivityLink({ eventId, onClick, ...props }: React.ComponentProps<typeof Link> & { eventId?: string }) {
  const open = React.useContext(Ctx);
  return (
    <Link
      {...props}
      onClick={(e) => {
        onClick?.(e);
        if (!open || !eventId || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open(eventId);
      }}
    />
  );
}
