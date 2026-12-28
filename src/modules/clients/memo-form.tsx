"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/form";
import { useRun } from "@/modules/kanban/use-run";
import { addClientMemoAction } from "./actions";

export function MemoForm({ clientId, members, suggested }: { clientId: string; members: { id: string; name: string }[]; suggested: string }) {
  const { run, pending, error, done } = useRun();
  const [body, setBody] = React.useState("");
  const [to, setTo] = React.useState(suggested);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addClientMemoAction(clientId, { body, recipientId: to }), "Recado anotado.", () => setBody(""));
      }}
    >
      <Field label="Recado" htmlFor="memo-body"><Textarea id="memo-body" rows={3} maxLength={1000} required value={body} onChange={(e) => setBody(e.target.value)} placeholder="Ex.: ligou perguntando da audiência; retornar à tarde." /></Field>
      <Field label="Para quem" htmlFor="memo-to">
        <Select id="memo-to" required value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Escolha…</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
      </Field>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
      <Button type="submit" size="sm" loading={pending}>Anotar</Button>
    </form>
  );
}
