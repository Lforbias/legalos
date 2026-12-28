"use client";

import * as React from "react";
import { Tag, X } from "lucide-react";
import { setEventTagsAction } from "./monitoring-actions";
import { safeAction } from "@/lib/safe-action";

/** Etiquetas de um andamento: mostra e, para quem edita, adiciona/remove sem sair da linha do tempo. */
export function EventTags({ caseId, eventId, tags, canWrite }: { caseId: string; eventId: string; tags: string[]; canWrite: boolean }) {
  const [list, setList] = React.useState(tags);
  const [adding, setAdding] = React.useState(false);
  const [value, setValue] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const save = (next: string[]) => start(async () => {
    const r = await safeAction(() => setEventTagsAction(caseId, eventId, next));
    if (!r.ok) setError(r.message ?? "Não foi possível salvar a etiqueta.");
    else { setError(null); setList(r.data ?? next); setValue(""); setAdding(false); }
  });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {list.map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px]">
          <Tag className="h-3 w-3 text-muted" aria-hidden />{t}
          {canWrite ? <button type="button" aria-label={`Remover etiqueta ${t}`} disabled={pending} onClick={() => save(list.filter((x) => x !== t))} className="text-muted hover:text-fg"><X className="h-3 w-3" aria-hidden /></button> : null}
        </span>
      ))}
      {canWrite ? (adding ? (
        <form onSubmit={(e) => { e.preventDefault(); if (value.trim()) save([...list, value]); }} className="inline-flex items-center gap-1">
          <label htmlFor={`tag-${eventId}`} className="sr-only">Nova etiqueta</label>
          <input id={`tag-${eventId}`} autoFocus value={value} maxLength={30} onChange={(e) => setValue(e.target.value)} onBlur={() => { if (!value.trim()) setAdding(false); }} placeholder="Etiqueta" className="h-6 w-28 rounded border border-border bg-surface px-1.5 text-[11px]" />
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted hover:text-fg"><Tag className="h-3 w-3" aria-hidden />Etiqueta</button>
      )) : null}
      {error ? <span role="alert" className="text-[11px] text-danger">{error}</span> : null}
    </div>
  );
}
