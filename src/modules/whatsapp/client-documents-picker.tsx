"use client";

import { FolderOpen } from "lucide-react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { safeAction } from "@/lib/safe-action";
import { listClientDocumentsToSendAction } from "./client-documents-actions";

export type ClientDocumentRef = { id: string; name: string };

/** Escolher não envia: só leva o documento para a confirmação da conversa. */
function DocumentList({ clientId, onPick }: { clientId: string; onPick: (d: ClientDocumentRef) => void }) {
  const [state, setState] = React.useState<{ docs?: ClientDocumentRef[]; error?: string }>({});
  React.useEffect(() => {
    let alive = true;
    void safeAction(() => listClientDocumentsToSendAction(clientId)).then((r) => {
      if (!alive) return;
      setState(r.ok && r.data ? { docs: r.data } : { error: (!r.ok && r.message) || "Não foi possível listar os documentos." });
    });
    return () => { alive = false; };
  }, [clientId]);
  if (state.error) return <p role="alert" className="px-2.5 py-2 text-sm text-danger">{state.error}</p>;
  if (!state.docs) return <p role="status" className="px-2.5 py-2 text-sm text-muted">Carregando…</p>;
  if (!state.docs.length) return <p className="px-2.5 py-2 text-sm text-muted">Este cliente não tem documentos.</p>;
  return (
    <>
      {state.docs.map((d) => (
        <button key={d.id} role="menuitem" type="button" className="block w-full break-words rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => onPick(d)}>{d.name}</button>
      ))}
    </>
  );
}

export function ClientDocumentsMenu({ clientId, onPick }: { clientId: string; onPick: (d: ClientDocumentRef) => void }) {
  return (
    <Menu label="Documentos do cliente" align="left" panelClassName="bottom-full mb-2 mt-0 max-h-64 w-72 overflow-y-auto" trigger={<span title="Documentos do cliente" className="flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-surface-3"><FolderOpen className="h-5 w-5" aria-hidden /></span>}>
      {(close) => <DocumentList clientId={clientId} onPick={(d) => { close(); onPick(d); }} />}
    </Menu>
  );
}

export function ConfirmDocumentSend({ document, to, pending, onConfirm, onCancel }: { document: ClientDocumentRef; to: string; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="group" aria-label="Confirmar envio de documento" className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-3 text-sm" data-testid="wa-confirm-document">
      <span className="min-w-0 flex-1 break-words">Enviar <strong>{document.name}</strong> para <strong>{to}</strong>?</span>
      <Button size="sm" loading={pending} onClick={onConfirm}>Enviar documento</Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>Não enviar</Button>
    </div>
  );
}
