"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { ackAlertAction, addKnownIssueAction, mergeProspectsAction, removeKnownIssueAction } from "./wave7-actions";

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

export function AckButton({ alertKey }: { alertKey: string }) {
  const { run, pending, error } = useRun();
  return <div>{error}<Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => ackAlertAction(alertKey))}>Estou vendo</Button></div>;
}

export function KnownIssuesAdmin({ items }: { items: { id: string; title: string; note: string }[] }) {
  const { run, pending, error } = useRun();
  const [title, setTitle] = React.useState("");
  const [note, setNote] = React.useState("");
  return (
    <details className="mb-4 rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">Problemas conhecidos ({items.length})</summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted">Aparecem para todos os escritórios na janela “Reportar problema”. Não escreva nome de ninguém.</p>
        {error}
        <ul className="divide-y divide-border">
          {items.map((i) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>{i.title}{i.note ? <span className="text-muted"> · {i.note}</span> : null}</span><Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => removeKnownIssueAction(i.id))}>Resolvido, tirar</Button></li>)}
        </ul>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run(() => addKnownIssueAction(title, note), () => { setTitle(""); setNote(""); }); }}>
          <Input aria-label="Problema" placeholder="O que está acontecendo" required maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full sm:w-72" />
          <Input aria-label="Contorno" placeholder="Como contornar (opcional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="w-full sm:w-72" />
          <Button type="submit" size="sm" loading={pending}>Publicar aviso</Button>
        </form>
      </div>
    </details>
  );
}

export function Duplicates({ groups }: { groups: { id: string; name: string; stage: string }[][] }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-3 text-sm">
      {error}
      {groups.map((g) => (
        <ul key={g[0]!.id} className="border-b border-border pb-2">
          {g.map((r, i) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
              <span>{r.name} <span className="text-muted">· {r.stage}</span></span>
              {i === 0 ? <span className="text-xs text-muted">mais antigo, fica</span> : <Button size="sm" variant="secondary" loading={pending} onClick={() => { if (window.confirm(`Juntar “${r.name}” em “${g[0]!.name}”? Não dá para desfazer.`)) run(() => mergeProspectsAction(g[0]!.id, r.id)); }}>Juntar no primeiro</Button>}
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
