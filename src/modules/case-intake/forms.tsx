"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { acceptIntakeAction, answerIntakeAction, cancelIntakeAction, returnIntakeAction, sendIntakeAction } from "./actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (action: () => Promise<ActionState<unknown>>) =>
    start(async () => {
      setError(null);
      const res = await safeAction(action);
      // o que foi digitado continua na tela se der erro
      if (!res.ok) setError(Object.values(res.fieldErrors ?? {})[0]?.[0] ?? res.message ?? "Não foi possível concluir.");
      else router.refresh();
    });
  return { pending, error, run };
}

export function SendIntakeForm({ caseId, lawyers }: { caseId: string; lawyers: { id: string; name: string }[] }) {
  const { pending, error, run } = useRun();
  const [lawyerId, setLawyer] = React.useState("");
  const [told, setTold] = React.useState("");
  const [promised, setPromised] = React.useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => sendIntakeAction(caseId, { lawyerId, told, promised })); }}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field label="Advogado" htmlFor="intake-lawyer" required>
        <Select id="intake-lawyer" value={lawyerId} required onChange={(e) => setLawyer(e.target.value)}>
          <option value="">Escolha</option>
          {lawyers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
      </Field>
      <Field label="O que o cliente contou" htmlFor="intake-told" required>
        <Textarea id="intake-told" rows={3} value={told} required onChange={(e) => setTold(e.target.value)} />
      </Field>
      <Field label="O que foi prometido" htmlFor="intake-promised">
        <Textarea id="intake-promised" rows={2} value={promised} onChange={(e) => setPromised(e.target.value)} />
      </Field>
      <Button type="submit" size="sm" loading={pending}>Enviar para o advogado aceitar</Button>
    </form>
  );
}

export function DecideIntake({ id }: { id: string }) {
  const { pending, error, run } = useRun();
  const [reason, setReason] = React.useState("");
  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" loading={pending} onClick={() => run(() => acceptIntakeAction(id))}>Aceitar o caso</Button>
      <Field label="O que falta, ou por que recusa" htmlFor="intake-reason">
        <Textarea id="intake-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => returnIntakeAction(id, "missing", reason))}>Pedir o que falta</Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => returnIntakeAction(id, "refuse", reason))}>Recusar</Button>
      </div>
    </div>
  );
}

export function AnswerIntake({ id }: { id: string }) {
  const { pending, error, run } = useRun();
  const [answer, setAnswer] = React.useState("");
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => answerIntakeAction(id, answer)); }}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field label="O que faltava" htmlFor="intake-answer" required>
        <Textarea id="intake-answer" rows={2} value={answer} required onChange={(e) => setAnswer(e.target.value)} />
      </Field>
      <Button type="submit" size="sm" loading={pending}>Devolver ao advogado</Button>
    </form>
  );
}

export function CancelIntake({ id }: { id: string }) {
  const { pending, error, run } = useRun();
  return (
    <div>
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => cancelIntakeAction(id))}>Cancelar passagem</Button>
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
