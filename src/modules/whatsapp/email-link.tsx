"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EmailLink } from "@/server/services/email-links.service";
import { searchClientsAction } from "./actions";
import { emailLinkAction, setEmailLinkAction } from "./email-actions";

/** Botão na conversa de e-mail que abre um painel lateral para escolher o cliente e o processo. */
export function EmailLinkButton({ id, clientName }: { id: string; clientName: string | null }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const router = useRouter();
  const [link, setLink] = React.useState<EmailLink | null>(null);
  const [term, setTerm] = React.useState("");
  const [found, setFound] = React.useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function load() {
    const r = await emailLinkAction(id).catch(() => null);
    if (r?.ok && r.data) setLink(r.data);
    else setError(r?.message || "Não foi possível carregar.");
  }

  async function save(clientId: string | null, caseId: string | null) {
    setBusy(true);
    setError("");
    const r = await setEmailLinkAction(id, { clientId, caseId }).catch(() => null);
    if (r?.ok) {
      setFound(null);
      setTerm("");
      await load();
      router.refresh();
    } else setError(r?.message || "Não foi possível salvar.");
    setBusy(false);
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const r = await searchClientsAction(term).catch(() => null);
    if (r?.ok) setFound(r.data ?? []);
    else setError(r?.message || "Não foi possível buscar.");
  }

  return (
    <>
      <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => { setLink(null); setError(""); setFound(null); ref.current?.showModal(); void load(); }}>
        {clientName ? `Cliente: ${clientName}` : "Ligar a um cliente"}
      </Button>
      <dialog ref={ref} aria-labelledby={titleId} onClick={(e) => e.target === ref.current && ref.current?.close()} className="m-0 ml-auto h-dvh max-h-dvh w-[min(440px,100vw)] max-w-full border-l border-border bg-bg p-0 text-left text-fg backdrop:bg-black/60">
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <h2 id={titleId} className="text-lg font-semibold">Cliente e processo</h2>
            <button type="button" aria-label="Fechar" onClick={() => ref.current?.close()} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm">
            {error ? <p role="alert" className="text-warning">{error}</p> : null}
            {!link && !error ? <p className="text-muted">Carregando…</p> : null}
            {link ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p>{link.client ? link.client.name : "Nenhum cliente ligado."}</p>
                  {link.client && !link.hidden ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null, null)}>Desligar</Button> : null}
                </div>
                {link.client && !link.hidden ? (
                  <label className="block space-y-1">
                    <span className="text-xs text-muted">Processo</span>
                    <select disabled={busy} className="w-full rounded-lg border border-border bg-bg p-2" value={link.caseId ?? ""} onChange={(e) => save(link.client!.id, e.target.value || null)}>
                      <option value="">{link.options.length === 1 ? "Automático (único do cliente)" : "Sem processo marcado"}</option>
                      {link.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                  </label>
                ) : null}
                {!link.hidden ? (
                  <form onSubmit={search} className="space-y-2 border-t border-border pt-3">
                    <label className="block text-xs text-muted" htmlFor={`${titleId}-q`}>{link.client ? "Trocar de cliente" : "Buscar cliente por nome ou CPF/CNPJ"}</label>
                    <div className="flex gap-2">
                      <input id={`${titleId}-q`} className="min-w-0 flex-1 rounded-lg border border-border bg-bg p-2" value={term} onChange={(e) => setTerm(e.target.value)} />
                      <Button type="submit" size="sm" variant="secondary">Buscar</Button>
                    </div>
                    {found && !found.length ? <p className="text-xs text-muted">Nenhum cliente encontrado.</p> : null}
                    <ul className="space-y-1">
                      {found?.map((c) => <li key={c.id}><button type="button" disabled={busy} className="w-full cursor-pointer rounded-md border border-border px-3 py-2 text-left hover:bg-surface-2" onClick={() => save(c.id, null)}>{c.name}</button></li>)}
                    </ul>
                  </form>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </dialog>
    </>
  );
}
