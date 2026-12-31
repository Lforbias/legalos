"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form";
import { addObjectionAction, bringTrialsAction, removeObjectionAction } from "./wave6-actions";
import { useRun } from "./use-run";

export function BringTrialsButton({ count }: { count: number }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" loading={pending} onClick={() => run(bringTrialsAction)}>Levar {count} {count === 1 ? "teste" : "testes"} para o funil</Button>
    </div>
  );
}

export function Objections({ items, canEdit }: { items: { id: string; objection: string; answer: string }[]; canEdit: boolean }) {
  const { run, pending, error } = useRun();
  const [objection, setObjection] = React.useState("");
  const [answer, setAnswer] = React.useState("");
  return (
    <div className="space-y-3 text-sm">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {items.length === 0 ? <p className="text-muted">Nenhuma objeção anotada ainda.</p> : items.map((i) => (
        <details key={i.id} className="border-b border-border pb-2">
          <summary className="cursor-pointer font-medium">{i.objection}</summary>
          <p className="mt-1 whitespace-pre-wrap">{i.answer}</p>
          {canEdit ? <Button size="sm" variant="ghost" loading={pending} onClick={() => { if (window.confirm("Apagar esta objeção?")) run(() => removeObjectionAction(i.id)); }}>Apagar</Button> : null}
        </details>
      ))}
      {canEdit ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => addObjectionAction(objection, answer), () => { setObjection(""); setAnswer(""); }); }}>
          <Input aria-label="Objeção" placeholder="Objeção ouvida. Ex.: está caro" required maxLength={200} value={objection} onChange={(e) => setObjection(e.target.value)} />
          <Textarea aria-label="Resposta" placeholder="Como responder" rows={3} required maxLength={2000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <Button type="submit" size="sm" variant="secondary" loading={pending}>Guardar</Button>
        </form>
      ) : null}
    </div>
  );
}
