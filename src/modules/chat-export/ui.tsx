"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field, Input, Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { deleteChatExportAction, generateChatAnnexAction, markChatMessageAction, transcribeChatAction } from "./actions";

export function UploadChatForm({ clientId, cases }: { clientId: string; cases: { id: string; title: string }[] }) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        data.set("clientId", clientId);
        setPending(true);
        setError(null);
        try {
          const res = await fetch("/api/chat-exports", { method: "POST", body: data });
          const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
          if (res.ok && body.id) router.push(`/clientes/${clientId}/conversas/${body.id}`);
          else setError(body.error ?? "Não foi possível enviar o arquivo.");
        } catch {
          setError("Não enviou. Verifique a internet e tente de novo.");
        } finally {
          setPending(false);
        }
      }}
    >
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field label="Arquivo de “Exportar conversa” (ZIP ou TXT, até 16 MB)" htmlFor="chat-file" required>
        <Input id="chat-file" name="file" type="file" accept=".zip,.txt" required />
      </Field>
      {cases.length ? (
        <Field label="Processo (opcional)" htmlFor="chat-case" hint="Se o processo for sigiloso, só a equipe dele vê a conversa.">
          <Select id="chat-case" name="caseId" defaultValue="">
            <option value="">Só do cliente</option>
            {cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
      ) : null}
      <Button type="submit" loading={pending}>Enviar conversa</Button>
    </form>
  );
}

export function MarkBox({ exportId, seq, marked }: { exportId: string; seq: number; marked: boolean }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [value, setValue] = React.useState(marked);
  const [error, setError] = React.useState(false);
  return (
    <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
      <input
        type="checkbox"
        checked={value}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          setValue(next);
          setError(false);
          start(async () => {
            const res = await safeAction(() => markChatMessageAction(exportId, seq, next));
            if (!res.ok) {
              setValue(!next);
              setError(true);
            } else router.refresh();
          });
        }}
      />
      {error ? <span role="alert" className="text-danger">Não salvou</span> : "Marcar"}
    </label>
  );
}

export function ChatExportTools({ exportId, marked, pendingAudios, canTranscribe }: { exportId: string; marked: number; pendingAudios: number; canTranscribe: boolean }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [documentId, setDocumentId] = React.useState<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!marked || pending}
          onClick={() =>
            start(async () => {
              setError(null);
              setDocumentId(null);
              const res = await safeAction(() => generateChatAnnexAction(exportId));
              if (res.ok && res.data) setDocumentId(res.data.documentId);
              else setError(res.ok ? "Não foi possível gerar." : (res.message ?? "Não foi possível gerar."));
            })
          }
        >
          Gerar anexo em PDF ({marked} {marked === 1 ? "marcada" : "marcadas"})
        </Button>
        {canTranscribe && pendingAudios ? (
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(null);
                const res = await safeAction(() => transcribeChatAction(exportId));
                if (!res.ok) setError(res.message ?? "Não foi possível transcrever.");
                router.refresh();
              })
            }
          >
            Transcrever áudios marcados ({pendingAudios})
          </Button>
        ) : null}
        {pending ? <span role="status" className="text-sm text-muted">Trabalhando…</span> : null}
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {documentId ? <Alert tone="success">Anexo guardado nos Documentos. <Link href={`/documentos/${documentId}`} className="underline">Abrir o PDF</Link></Alert> : null}
    </div>
  );
}

export function DeleteChatExport({ exportId, clientId }: { exportId: string; clientId: string }) {
  const router = useRouter();
  return (
    <ConfirmAction
      label="Excluir conversa"
      confirmLabel="Excluir conversa"
      description="Apaga o arquivo original e as marcações. Os anexos em PDF já gerados continuam nos Documentos."
      action={() => deleteChatExportAction(exportId)}
      onDone={() => router.push(`/clientes/${clientId}/conversas`)}
    />
  );
}
