"use client";

import * as React from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DossierFileContent } from "@/server/services/dossier.service";
import { previewDossierAction, sendDossierAction } from "./dossier-actions";
import { plural } from "@/lib/format/plural";

/** Botão "Dossiê": mostra o que iria para o Drive e só grava quando a pessoa manda. */
export function DossierButton({ clientId, openRef }: { clientId: string; /** Sem botão: abre por outro controle (menu). */ openRef?: React.Ref<() => void> }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const [data, setData] = React.useState<{ files: DossierFileContent[]; drive: boolean } | null>(null);
  const [message, setMessage] = React.useState("");
  const [folderUrl, setFolderUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function open() {
    setData(null);
    setMessage("");
    setFolderUrl("");
    ref.current?.showModal();
    const r = await previewDossierAction(clientId).catch(() => null);
    if (r?.ok && r.data) setData(r.data);
    else setMessage(r?.message || "Não foi possível montar o dossiê.");
  }

  React.useImperativeHandle(openRef, () => () => void open());

  async function send() {
    setBusy(true);
    setMessage("");
    const r = await sendDossierAction(clientId).catch(() => null);
    if (r?.ok && r.data) {
      setFolderUrl(r.data.folderUrl);
      setMessage(`Gravado no Drive: ${r.data.written} ${plural(r.data.written, "arquivo", "arquivos")} ${plural(r.data.written, "novo ou alterado", "novos ou alterados")}, ${r.data.unchanged} sem mudança, ${r.data.removed} ${plural(r.data.removed, "removido", "removidos")}.`);
    } else setMessage(r?.message || "Não foi possível gravar no Drive.");
    setBusy(false);
  }

  return (
    <>
      {openRef ? null : <Button variant="secondary" aria-haspopup="dialog" onClick={open}>Dossiê</Button>}
      <dialog ref={ref} aria-labelledby={titleId} onClick={(e) => e.target === ref.current && ref.current?.close()} className="m-0 ml-auto h-dvh max-h-dvh w-[min(520px,100vw)] max-w-full border-l border-border bg-bg p-0 text-left text-fg backdrop:bg-black/60">
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <h2 id={titleId} className="text-lg font-semibold">Dossiê do cliente</h2>
            <button type="button" aria-label="Fechar" onClick={() => ref.current?.close()} className="cursor-pointer rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg"><X className="h-4 w-4" aria-hidden /></button>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-4 py-3">
            <p className="text-xs text-muted">Sem senhas do cofre e sem processos sigilosos. Inclui financeiro e notas internas: não compartilhe a pasta com o cliente.</p>
            {message ? <p role="status" className="text-sm text-warning">{message}</p> : null}
            {folderUrl ? <a className="text-sm text-primary-text hover:underline" href={folderUrl} target="_blank" rel="noreferrer">Abrir a pasta no Drive</a> : null}
            {!data && !message ? <p className="text-sm text-muted">Montando…</p> : null}
            {data?.files.map((file) => (
              <details key={file.path} className="rounded-lg border border-border bg-surface">
                <summary className="cursor-pointer break-all p-3 text-sm">{file.path}</summary>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-border p-3 text-xs text-muted">{file.content}</pre>
              </details>
            ))}
          </div>
          {data ? (
            <div className="border-t border-border px-4 py-3">
              {data.drive ? <Button loading={busy} onClick={send}>Gravar no Drive</Button> : <p className="text-sm text-muted">Ligue o Google Drive em Integrações para gravar.</p>}
            </div>
          ) : null}
        </div>
      </dialog>
    </>
  );
}
