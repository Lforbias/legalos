"use client";

import Link from "next/link";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { formatWaId } from "@/lib/whatsapp/phone";
import type { MessageHit } from "@/server/services/chat-search.service";
import { searchMessagesAction } from "./actions";

/** Busca no texto das mensagens. O termo vai só no corpo da ação, nunca no endereço da página. */
export function MessageSearch({ accountId, timeZone }: { accountId?: string; timeZone: string }) {
  const [q, setQ] = React.useState("");
  const [result, setResult] = React.useState<{ q: string; accountId?: string; items: MessageHit[]; next: string | null } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  // Trocar o número do filtro invalida o resultado anterior.
  const shown = result && result.accountId === accountId ? result : null;
  const search = (term: string, before?: string) => start(async () => {
    setError(null);
    try {
      const r = await searchMessagesAction(term, { accountId: accountId ?? null, before: before ?? null });
      if (!r.ok || !r.data) return setError(r.message ?? "Não foi possível buscar.");
      const page = r.data;
      setResult((now) => ({ q: term, accountId, items: before && now ? [...now.items, ...page.items] : page.items, next: page.nextCursor }));
    } catch {
      setError("Falha de comunicação ao buscar. Tente novamente.");
    }
  });
  const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone });
  return (
    <details className="border-b border-border px-4 py-2" data-testid="wa-message-search">
      <summary className="cursor-pointer text-xs text-muted">Buscar no texto das mensagens</summary>
      <form className="mt-2 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 3) search(q.trim()); }}>
        <Input aria-label="Texto da mensagem" placeholder="Ao menos 3 letras" value={q} maxLength={80} onChange={(e) => setQ(e.target.value)} className="h-9 min-w-0 flex-1 text-xs" />
        <Button type="submit" size="sm" variant="secondary" loading={pending} disabled={q.trim().length < 3}>Buscar</Button>
        {shown ? <Button type="button" size="sm" variant="ghost" onClick={() => { setResult(null); setQ(""); setError(null); }}>Limpar</Button> : null}
      </form>
      {error ? <p role="alert" className="mt-2 text-xs text-danger">{error}</p> : null}
      {shown ? (
        <div className="mt-2 max-h-[40vh] space-y-1 overflow-y-auto" aria-live="polite">
          {shown.items.length === 0 ? <p className="text-xs text-muted">Nenhuma mensagem com “{shown.q}”.</p> : shown.items.map((h) => (
            <Link key={h.messageId} href={`/atendimento?c=${h.conversationId}`} className="block rounded-md border border-border p-2 text-xs hover:bg-surface-2" data-testid="wa-search-hit">
              <span className="flex justify-between gap-2">
                <span className="truncate font-medium">{h.clientName ?? h.contactName ?? formatWaId(h.waId)}</span>
                <span className="shrink-0 text-muted">{when(h.createdAt)}</span>
              </span>
              <span className="mt-0.5 block break-words text-muted">{h.direction === "IN" ? "Cliente" : "Equipe"}: {h.snippet}</span>
              {h.edited || h.deleted ? <span className="text-[10px] text-warning">{[h.edited ? "editada" : null, h.deleted ? "apagada" : null].filter(Boolean).join(" · ")}</span> : null}
            </Link>
          ))}
          {shown.next ? <Button size="sm" variant="ghost" loading={pending} onClick={() => search(shown.q, shown.next!)}>Mostrar mais resultados</Button> : null}
        </div>
      ) : null}
    </details>
  );
}
