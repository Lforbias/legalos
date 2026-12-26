"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DeadlineForm } from "./deadline-form";

/** Edição do prazo numa janela sobre a própria ficha. */
export function EditDeadlineButton(props: Omit<React.ComponentProps<typeof DeadlineForm>, "onClose" | "lockCase" | "noticeId">) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  React.useEffect(() => {
    if (open && ref.current && !ref.current.open) ref.current.showModal();
  }, [open]);
  const close = (saved: boolean) => {
    ref.current?.close();
    if (saved) router.refresh();
  };
  return (
    <>
      <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" aria-hidden /> Editar</Button>
      {open ? (
        <dialog ref={ref} aria-labelledby={titleId} onClose={() => setOpen(false)} className="m-auto max-h-[calc(100dvh-24px)] w-[min(820px,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50">
          <div className="space-y-4 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 id={titleId} className="text-lg font-semibold">Editar prazo</h2>
              <button type="button" aria-label="Fechar" onClick={() => close(false)} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
            </div>
            <DeadlineForm {...props} lockCase onClose={close} />
          </div>
        </dialog>
      ) : null}
    </>
  );
}
