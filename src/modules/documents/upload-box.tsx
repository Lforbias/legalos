"use client";

import { Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/form";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { useRun } from "@/modules/kanban/use-run";
import { fileDocumentAction } from "./actions";

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.pptx,.odt,.doc,.xls,.txt,.csv";

/** Pergunta de quem é o arquivo: um processo OU um cliente. */
export function FileDocumentForm({ documentId, canClients, canCases, onDone, onLater }: { documentId: string; canClients: boolean; canCases: boolean; onDone?: () => void; onLater?: () => void }) {
  const { run, pending, error } = useRun();
  const [client, setClient] = React.useState({ id: "", label: "" });
  const [kase, setKase] = React.useState({ id: "", label: "" });
  return (
    <div className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {canClients ? <Field label="Cliente" htmlFor="file-client"><ClientPicker id="file-client" value={client.id} label={client.label} onChange={(id, label) => { setClient({ id, label }); if (id) setKase({ id: "", label: "" }); }} /></Field> : null}
        {canCases ? <Field label="ou Processo" htmlFor="file-case"><CasePicker id="file-case" value={kase.id} label={kase.label} onChange={(id, label) => { setKase({ id, label }); if (id) setClient({ id: "", label: "" }); }} /></Field> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" loading={pending} disabled={!client.id && !kase.id} onClick={() => run(() => fileDocumentAction(documentId, kase.id ? { caseId: kase.id } : { clientId: client.id }), undefined, () => onDone?.())}>Vincular</Button>
        {onLater ? <Button type="button" size="sm" variant="ghost" onClick={onLater}>Deixar para depois</Button> : null}
      </div>
    </div>
  );
}

/** Botão e área de arrastar em Documentos: guarda primeiro, pergunta o cliente ou processo depois. */
export function DocumentUploadBox({ canClients, canCases }: { canClients: boolean; canCases: boolean }) {
  const router = useRouter();
  const input = React.useRef<HTMLInputElement>(null);
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [over, setOver] = React.useState(false);
  const [sent, setSent] = React.useState<{ id: string; name: string } | null>(null);

  const upload = (files: FileList | null) => {
    const file = files?.[0];
    if (!file || pending) return;
    setError(files.length > 1 ? "Um arquivo por vez: enviei só o primeiro." : null);
    setSent(null);
    start(async () => {
      try {
        const body = new FormData();
        body.set("file", file);
        body.set("semDono", "1");
        const res = await fetch("/api/documents", { method: "POST", body });
        const json = (await res.json().catch(() => ({}))) as { id?: string; name?: string; error?: string; fieldErrors?: Record<string, string[]> };
        if (!res.ok || !json.id) setError(json.fieldErrors?.file?.[0] ?? json.error ?? "Não foi possível enviar o arquivo.");
        else {
          setSent({ id: json.id, name: json.name ?? file.name });
          router.refresh();
        }
      } catch {
        setError("Falha de comunicação com o servidor.");
      } finally {
        if (input.current) input.current.value = "";
      }
    });
  };

  return (
    <div className="mb-4 space-y-2">
      <div
        data-testid="upload-drop"
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}
        className={`flex flex-wrap items-center gap-3 rounded-xl border border-dashed p-4 ${over ? "border-primary bg-surface-2" : "border-border"}`}
      >
        <input ref={input} id="repository-file" type="file" accept={ACCEPT} className="sr-only" aria-label="Escolher arquivo para enviar" onChange={(e) => upload(e.target.files)} />
        <Button type="button" loading={pending} onClick={() => input.current?.click()}><Upload className="h-4 w-4" aria-hidden /> Enviar arquivo</Button>
        <span className="text-sm text-muted">ou arraste para cá · até 8 MB</span>
      </div>
      {error ? <Alert tone="warning">{error}</Alert> : null}
      {sent ? (
        <div className="rounded-xl border border-border bg-surface p-4" data-testid="upload-ask">
          <p className="mb-3 text-sm"><Link href={`/documentos/${sent.id}`} className="font-medium text-primary-text hover:underline">{sent.name}</Link> foi guardado. De qual cliente ou processo é?</p>
          <FileDocumentForm documentId={sent.id} canClients={canClients} canCases={canCases} onDone={() => setSent(null)} onLater={() => setSent(null)} />
        </div>
      ) : null}
    </div>
  );
}
