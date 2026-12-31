"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { blockEmailAction, createCannedReplyAction, deleteCannedReplyAction, proposalFromReportAction, setOfficeTagsAction, snoozeProposalAction, unblockEmailAction } from "./tools-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else {
        after?.();
        router.refresh();
      }
    });
  };
  return { run, pending, error: error ? <Alert tone="error">{error}</Alert> : null };
}

export function OfficeTagsControl({ orgId, tags }: { orgId: string; tags: string[] }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(tags.join(", "));
  return (
    <form className="mt-2 space-y-1" onSubmit={(e) => { e.preventDefault(); run(() => setOfficeTagsAction(orgId, value)); }}>
      {error}
      <label htmlFor={`tags-${orgId}`} className="block text-xs text-muted">Etiquetas (separe por vírgula)</label>
      <div className="flex gap-2">
        <Input id={`tags-${orgId}`} value={value} onChange={(e) => setValue(e.target.value)} placeholder="VIP, piloto" maxLength={300} />
        <Button type="submit" size="sm" variant="secondary" loading={pending} disabled={value === tags.join(", ")}>Salvar</Button>
      </div>
    </form>
  );
}

export function BlockList({ items }: { items: { value: string; reason: string | null }[] }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState("");
  const [reason, setReason] = React.useState("");
  return (
    <div className="space-y-3 p-4 text-sm">
      {error}
      <p className="text-muted">Quem estiver na lista não consegue criar conta. E-mails temporários já são recusados sozinhos.</p>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run(() => blockEmailAction(value, reason), () => { setValue(""); setReason(""); }); }}>
        <Input aria-label="E-mail ou domínio" placeholder="e-mail ou domínio" required value={value} onChange={(e) => setValue(e.target.value)} className="w-full sm:w-64" />
        <Input aria-label="Motivo" placeholder="Motivo (opcional)" value={reason} onChange={(e) => setReason(e.target.value)} className="w-full sm:w-64" />
        <Button type="submit" size="sm" loading={pending}>Bloquear</Button>
      </form>
      {items.length ? (
        <ul className="divide-y divide-border">
          {items.map((i) => (
            <li key={i.value} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span className="break-all">{i.value} {i.reason ? <span className="text-muted">· {i.reason}</span> : null}</span>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => unblockEmailAction(i.value))}>Liberar</Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function CannedReplies({ items }: { items: { id: string; title: string; body: string }[] }) {
  const { run, pending, error } = useRun();
  const [title, setTitle] = React.useState("");
  const [body, setBody] = React.useState("");
  const [copied, setCopied] = React.useState("");
  return (
    <details className="mb-4 rounded-lg border border-border bg-surface p-4 text-sm">
      <summary className="cursor-pointer font-medium">Respostas prontas ({items.length})</summary>
      <div className="mt-3 space-y-3">
        {error}
        {copied ? <p role="status" className="text-xs text-success">{copied}</p> : null}
        <ul className="divide-y divide-border">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
              <div className="min-w-0 flex-1"><p className="font-medium">{i.title}</p><p className="whitespace-pre-wrap break-words text-muted">{i.body}</p></div>
              <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(i.body).then(() => setCopied(`“${i.title}” copiada.`), () => setCopied("Selecione e copie o texto."))}>Copiar</Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => deleteCannedReplyAction(i.id))}>Apagar</Button>
            </li>
          ))}
        </ul>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => createCannedReplyAction(title, body), () => { setTitle(""); setBody(""); }); }}>
          <Input aria-label="Nome da resposta" placeholder="Nome (ex.: Pedido anotado)" required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Textarea aria-label="Texto da resposta" placeholder="Texto da resposta" required rows={3} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" size="sm" loading={pending}>Guardar resposta</Button>
        </form>
      </div>
    </details>
  );
}

export function ToProposalButton({ reportId }: { reportId: string }) {
  const { run, pending, error } = useRun();
  const [done, setDone] = React.useState(false);
  return (
    <div className="space-y-1">
      {error}
      {done ? <p role="status" className="text-xs text-success">Virou proposta em Aprovações.</p> : <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => proposalFromReportAction(reportId), () => setDone(true))}>Virar proposta</Button>}
    </div>
  );
}

export function SnoozeControl({ id, snoozed }: { id: string; snoozed: boolean }) {
  const { run, pending, error } = useRun();
  const [date, setDate] = React.useState("");
  if (snoozed) return <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => snoozeProposalAction(id, null))}>Trazer de volta agora</Button>;
  return (
    <div className="space-y-1">
      {error}
      <div className="flex gap-2">
        <Input type="date" aria-label="Adiar até" value={date} onChange={(e) => setDate(e.target.value)} />
        <Button size="sm" variant="ghost" loading={pending} disabled={!date} onClick={() => run(() => snoozeProposalAction(id, date))}>Adiar</Button>
      </div>
    </div>
  );
}
