"use client";

import * as React from "react";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/dates/format";
import { fullTimelineAction, markWhatsappAction } from "./actions";
import type { HistoryItem } from "@/server/services/case-extras.service";

const ORIGIN_LABEL = { cliente: "Cliente", escritorio: "Escritório", troca: "Troca", tribunal: "Tribunal e outra parte" } as const;

/** Botão "Linha completa": abre um painel lateral por cima da página, sem mexer no que está nela. */
export function FullTimelineButton({ openRef, ...target }: ({ caseId: string } | { clientId: string }) & { /** Sem botão: abre por outro controle (menu). */ openRef?: React.Ref<() => void> }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [data, setData] = React.useState<{ items: HistoryItem[]; timezone: string; pending: number; canMark: boolean } | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function load() {
    setError(null);
    const result = await fullTimelineAction(target).catch(() => null);
    if (result?.ok && result.data) setData(result.data);
    else setError(result?.message || "Não foi possível carregar. Feche e tente de novo.");
  }

  function open() {
    setData(null);
    ref.current?.showModal();
    void load();
  }

  React.useImperativeHandle(openRef, () => open);

  return (
    <>
      {openRef ? null : <Button variant="secondary" size={"caseId" in target ? "sm" : "md"} aria-haspopup="dialog" onClick={open}>Linha completa</Button>}
      <dialog ref={ref} aria-labelledby={titleId} onClick={(e) => e.target === ref.current && ref.current?.close()} className="m-0 ml-auto h-dvh max-h-dvh w-[min(440px,100vw)] max-w-full border-l border-border bg-bg p-0 text-left text-fg backdrop:bg-black/60">
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <h2 id={titleId} className="text-lg font-semibold">Linha completa</h2>
            <button type="button" aria-label="Fechar" onClick={() => ref.current?.close()} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
            {error ? <p role="alert" className="text-sm text-warning">{error}</p> : null}
            {!data && !error ? <p className="text-sm text-muted">Carregando…</p> : null}
            {data?.pending ? <p className="mb-3 text-sm text-warning">{data.pending === 1 ? "1 conversa, ligação ou e-mail sem processo marcado." : `${data.pending} conversas, ligações ou e-mails sem processo marcado.`}</p> : null}
            {data && data.items.length === 0 ? <p className="text-sm text-muted">Sem registros.</p> : null}
            <ol className="space-y-2">
              {data?.items.map((item, index) => {
                const href = item.href ?? (item.documentId ? `/api/documents/${item.documentId}` : undefined);
                return (
                  <li key={`${item.source}-${item.at}-${index}`} className="rounded-lg border border-border bg-surface p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge>{item.source}</Badge>
                      {item.upcoming ? <Badge tone="info">A acontecer</Badge> : null}
                      <span className="text-xs text-muted">{ORIGIN_LABEL[item.origin ?? "escritorio"]}</span>
                    </div>
                    {item.caseTitle ? <p className="mt-1 text-xs text-muted">{item.caseTitle}</p> : null}
                    <p className="mt-1 text-sm">{href ? <a className="text-primary-text hover:underline" href={href}>{item.title}</a> : item.title}</p>
                    <p className="mt-0.5 text-xs text-muted">{formatDateTime(new Date(item.at), data.timezone)}{item.by ? ` · por ${item.by}` : ""}</p>
                    {item.detail ? <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-muted">{item.detail}</p> : null}
                    {item.mark && item.mark.options.length > 1 ? <MarkCase mark={item.mark} canMark={data.canMark} onSaved={load} /> : null}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </dialog>
    </>
  );
}

/** Aparece só quando há mais de um processo possível: quem escolhe é a pessoa. */
function MarkCase({ mark, canMark, onSaved }: { mark: NonNullable<HistoryItem["mark"]>; canMark: boolean; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = React.useState(false);
  const [chosen, setChosen] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const names = mark.options.filter((o) => mark.caseIds.includes(o.id)).map((o) => o.label);

  async function save() {
    setBusy(true);
    setError(null);
    const result = await markWhatsappAction({ conversationId: mark.conversationId, refKey: mark.refKey, caseIds: chosen }).catch(() => null);
    if (result?.ok) {
      await onSaved();
      setEditing(false);
    } else setError(result?.message || "Não foi possível salvar.");
    setBusy(false);
  }

  return (
    <div className="mt-2 border-t border-border pt-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted">{names.length ? `Processo: ${names.join("; ")}` : "Sem processo marcado"}</span>
        {canMark && !editing ? <button type="button" className="cursor-pointer font-medium text-primary-text hover:underline" onClick={() => { setChosen(mark.caseIds); setEditing(true); }}>{names.length ? "Trocar" : "Marcar processo"}</button> : null}
      </div>
      {editing ? (
        <fieldset className="mt-2 space-y-1.5" disabled={busy}>
          <legend className="sr-only">Processos desta conversa</legend>
          {mark.options.map((o) => (
            <label key={o.id} className="flex items-start gap-2">
              <input type={mark.refKey === "email" ? "radio" : "checkbox"} name={mark.conversationId} checked={chosen.includes(o.id)} onChange={(e) => setChosen(mark.refKey === "email" ? [o.id] : e.target.checked ? [...chosen, o.id] : chosen.filter((id) => id !== o.id))} />
              <span>{o.label}</span>
            </label>
          ))}
          <div className="flex gap-2 pt-1">
            <Button size="sm" onClick={save}>Salvar</Button>
            {mark.refKey === "email" && chosen.length ? <Button size="sm" variant="ghost" onClick={() => setChosen([])}>Nenhum</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
          </div>
          {error ? <p role="alert" className="text-warning">{error}</p> : null}
        </fieldset>
      ) : null}
    </div>
  );
}
