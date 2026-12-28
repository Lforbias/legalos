"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";
import { CaseShareToggle } from "./share-toggle";
import { useRun } from "@/modules/kanban/use-run";
import { SendToClient, type SendTarget } from "@/modules/whatsapp/send-to-client";
import { approveUpdateAction, chargePendingAction, createPendingAction, discardUpdateAction, draftUpdateAction, markPendingDoneAction, replyClientAction, sendMyMessageAction, setPendingStatusAction } from "./plus-actions";

export type UpdateRow = { id: string; originalText: string; plainText: string; status: string };

/** Equipe: andamentos em linguagem simples (rascunho → revisão humana → aprovado = visível ao cliente). */
export function PlainUpdatesPanel({ caseId, rows, canWrite, shared }: { caseId: string; rows: UpdateRow[]; canWrite: boolean; shared: boolean }) {
  const { run, pending, error } = useRun();
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const [clicked, setClicked] = React.useState("");
  return (
    <div className="space-y-4">
      {!shared ? <Alert tone="warning">Este processo não está compartilhado com o portal. Os textos aprovados só aparecem ao cliente depois que você compartilhar o processo.{canWrite ? <span className="mt-2 block"><CaseShareToggle caseId={caseId} shared={false} /></span> : null}</Alert> : null}
      <p className="text-sm text-muted">Cole o andamento do processo. O sistema sugere um texto simples (quando reconhece o tipo de andamento) ou você escreve. O cliente só vê depois que uma pessoa aprovar.</p>
      {canWrite ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fd = new FormData(form);
            run(() => draftUpdateAction(caseId, { originalText: fd.get("original"), plainText: fd.get("plain") }), undefined, () => form.reset());
          }}
        >
          <Field label="Andamento original (do tribunal)" htmlFor="pu-o"><Textarea id="pu-o" name="original" required rows={3} /></Field>
          <Field label="Texto em linguagem simples (opcional)" htmlFor="pu-p" hint="Em branco: o sistema usa o modelo do tipo de andamento, se houver."><Textarea id="pu-p" name="plain" rows={2} /></Field>
          <Button type="submit" loading={pending}>Criar rascunho</Button>
        </form>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="rounded-lg border border-border p-3 text-sm">
            <div className="mb-1 flex items-center gap-2"><Badge tone={r.status === "APPROVED" ? "success" : "warning"}>{r.status === "APPROVED" ? "Visível ao cliente" : "Rascunho"}</Badge></div>
            <p className="text-xs text-muted">Original: {r.originalText}</p>
            {r.status === "DRAFT" && canWrite ? (
              <div className="mt-2 space-y-2">
                <Textarea aria-label="Texto para o cliente" rows={3} value={edits[r.id] ?? r.plainText} onChange={(e) => setEdits((x) => ({ ...x, [r.id]: e.target.value }))} />
                <div className="flex gap-2">
                  <Button size="sm" disabled={pending} loading={pending && clicked === `ok:${r.id}`} onClick={() => { setClicked(`ok:${r.id}`); run(() => approveUpdateAction(r.id, caseId, edits[r.id] ?? r.plainText)); }}>Revisei e aprovo</Button>
                  <Button size="sm" variant="ghost" disabled={pending} loading={pending && clicked === `no:${r.id}`} onClick={() => { setClicked(`no:${r.id}`); run(() => discardUpdateAction(r.id, caseId)); }}>Descartar</Button>
                </div>
              </div>
            ) : <p className="mt-1">{r.plainText}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export type PendingRow = { id: string; title: string; description: string | null; status: string; dueDate: string | null; clientNote: string | null; chargeTarget?: SendTarget | null; lastCharge?: string | null };

export function ClientPendingsPanel({ clientId, rows, canWrite }: { clientId: string; rows: PendingRow[]; canWrite: boolean }) {
  const { run, pending, error } = useRun();
  const [clicked, setClicked] = React.useState("");
  const label: Record<string, string> = { OPEN: "Aberta", CLIENT_DONE: "Cliente diz que fez", DONE: "Concluída" };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Pendências aparecem no portal do cliente (levar documento, assinar, responder algo). Só o título e a descrição ficam visíveis a ele.</p>
      {canWrite ? (
        <form
          className="grid gap-2 sm:grid-cols-[2fr_2fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fd = new FormData(form);
            run(() => createPendingAction({ clientId, title: fd.get("title"), description: fd.get("description"), dueDate: fd.get("due") }), undefined, () => form.reset());
          }}
        >
          <Field label="O que o cliente precisa fazer" htmlFor="cp-t"><Input id="cp-t" name="title" required maxLength={160} /></Field>
          <Field label="Detalhe (opcional)" htmlFor="cp-d"><Input id="cp-d" name="description" maxLength={1000} /></Field>
          <Field label="Até" htmlFor="cp-due"><Input id="cp-due" name="due" type="date" /></Field>
          <Button type="submit" loading={pending}>Adicionar</Button>
        </form>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      <ul className="divide-y divide-border">
        {rows.length === 0 ? <li className="py-2 text-sm text-muted">Nenhuma pendência.</li> : null}
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 break-words">{r.title}{r.dueDate ? <span className="text-xs text-muted"> · até {r.dueDate.slice(8, 10)}/{r.dueDate.slice(5, 7)}</span> : null}{r.clientNote ? <span className="block text-xs text-muted">Cliente: {r.clientNote}</span> : null}</span>
            <span className="flex flex-wrap items-center gap-2"><Badge tone={r.status === "DONE" ? "success" : r.status === "CLIENT_DONE" ? "warning" : "neutral"}>{label[r.status] ?? r.status}</Badge>
              {canWrite && r.status !== "DONE" ? <Button size="sm" variant="secondary" disabled={pending} loading={pending && clicked === `done:${r.id}`} onClick={() => { setClicked(`done:${r.id}`); run(() => setPendingStatusAction(r.id, clientId, "DONE")); }}>Concluir</Button> : null}
              {canWrite ? <Button size="sm" variant="ghost" disabled={pending} loading={pending && clicked === `cancel:${r.id}`} onClick={() => { setClicked(`cancel:${r.id}`); run(() => setPendingStatusAction(r.id, clientId, "CANCELED")); }}>Cancelar</Button> : null}</span>
            {r.chargeTarget || r.lastCharge || r.status === "OPEN" ? (
              <div className="w-full space-y-1">
                <p className="text-xs text-muted">{r.lastCharge ? `Última cobrança: ${r.lastCharge}` : "Ainda não foi cobrado pelo WhatsApp."}</p>
                {r.chargeTarget ? <SendToClient compact label="Cobrar pelo WhatsApp" target={r.chargeTarget} send={(text) => chargePendingAction(r.id, clientId, text)} /> : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ReplyForm({ clientId }: { clientId: string }) {
  const { run, pending, error } = useRun();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        run(() => replyClientAction(clientId, String(new FormData(form).get("body") ?? "")), undefined, () => form.reset());
      }}
    >
      <Textarea name="body" rows={3} required maxLength={3000} aria-label="Resposta ao cliente" />
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button type="submit" loading={pending}>Enviar pelo portal</Button>
    </form>
  );
}

// ---- lado do cliente ----
export function MyPendingActions({ id }: { id: string }) {
  const router = useRouter();
  const { run, pending, error } = useRun();
  const [mode, setMode] = React.useState<"idle" | "file" | "done">("idle");
  const [note, setNote] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const [sending, setSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);
  const cancel = () => { setMode("idle"); setFiles([]); setSendError(null); };
  const send = async () => {
    setSendError(null);
    if (!files.length) return setSendError("Escolha um arquivo.");
    if (files.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024) return setSendError("Os arquivos precisam somar até 8 MB.");
    setSending(true);
    try {
      const body = new FormData();
      files.forEach((f) => body.append("file", f));
      body.set("note", note);
      const res = await fetch(`/api/portal/pendings/${id}`, { method: "POST", body });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        return setSendError(data?.error ?? "Não foi possível enviar o arquivo.");
      }
      cancel();
      router.refresh();
    } catch {
      setSendError("Falha de comunicação. Tente de novo.");
    } finally {
      setSending(false);
    }
  };
  const observation = (
    <label className="block text-xs text-muted">Observação (opcional)
      <Textarea className="mt-1" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
    </label>
  );
  if (mode === "idle") {
    return (
      <span className="flex flex-wrap items-center gap-2">
        {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
        <Button className="min-h-10" size="sm" onClick={() => setMode("file")}>Enviar arquivo</Button>
        <Button className="min-h-10" size="sm" variant="secondary" onClick={() => setMode("done")}>Já fiz</Button>
      </span>
    );
  }
  return (
    <div role="group" aria-label={mode === "file" ? "Enviar arquivo" : "Confirmar pendência feita"} className="w-full space-y-2">
      {mode === "file" ? (
        <label className="block text-xs text-muted">Foto ou PDF (até 8 MB no total)
          <input type="file" multiple accept="application/pdf,image/jpeg,image/png" className="mt-1 block w-full text-sm" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
        </label>
      ) : <p className="text-xs text-muted">Confirma? A equipe vai conferir.</p>}
      {observation}
      {sendError ?? error ? <p role="alert" className="text-xs text-danger">{sendError ?? error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {mode === "file"
          ? <Button className="min-h-10" size="sm" loading={sending} onClick={() => void send()}>Enviar para o escritório</Button>
          : <Button className="min-h-10" size="sm" loading={pending} onClick={() => run(() => markPendingDoneAction(id, note))}>Sim, já fiz</Button>}
        <Button className="min-h-10" size="sm" variant="ghost" disabled={pending || sending} onClick={cancel}>Cancelar</Button>
      </div>
    </div>
  );
}

export function MyMessageForm() {
  const router = useRouter();
  const { run, pending, error, done } = useRun();
  const [files, setFiles] = React.useState<File[]>([]);
  const [sending, setSending] = React.useState(false);
  const [fileResult, setFileResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const sendFiles = async (form: HTMLFormElement) => {
    if (files.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024) return setFileResult({ ok: false, text: "Os arquivos precisam somar até 8 MB." });
    setSending(true);
    try {
      const body = new FormData(form);
      const res = await fetch("/api/portal/messages", { method: "POST", body });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        return setFileResult({ ok: false, text: data?.error ?? "Não foi possível enviar o arquivo." });
      }
      form.reset();
      setFiles([]);
      setFileResult({ ok: true, text: "Arquivo enviado. A equipe responde por aqui." });
      router.refresh();
    } catch {
      setFileResult({ ok: false, text: "Falha de comunicação. Tente de novo." });
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        setFileResult(null);
        if (files.length) return void sendFiles(form);
        run(() => sendMyMessageAction(String(new FormData(form).get("body") ?? "")), "Mensagem enviada. A equipe responde por aqui.", () => form.reset());
      }}
    >
      <Textarea name="body" rows={3} required={!files.length} maxLength={2000} aria-label="Sua mensagem para a equipe" placeholder="Escreva sua dúvida ou recado" />
      <label className="block text-xs text-muted">Enviar foto ou arquivo (PDF, JPG ou PNG, até 8 MB)
        <input type="file" name="file" multiple accept="application/pdf,image/jpeg,image/png" className="mt-1 block w-full text-sm" onChange={(e) => setFiles([...(e.target.files ?? [])])} />
      </label>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      {fileResult ? <Alert tone={fileResult.ok ? "success" : "error"}>{fileResult.text}</Alert> : null}
      <Button type="submit" loading={pending || sending}>Enviar mensagem</Button>
    </form>
  );
}
