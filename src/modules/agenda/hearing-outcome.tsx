"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/form";
import { DeadlineForm } from "@/modules/deadlines/deadline-form";
import { EMPTY_DEADLINE } from "@/modules/deadlines/schemas";
import { EMPTY_TASK } from "@/modules/tasks/schemas";
import { TaskForm } from "@/modules/tasks/task-form";
import { recordHearingOutcomeAction } from "./actions";
import { EventForm } from "./event-form";
import { EMPTY_EVENT, HEARING_OUTCOMES, HEARING_OUTCOME_LABEL, type HearingOutcomeInput } from "./schemas";

type Next = "hearing" | "deadline" | "task";
const NEXT_LABEL: Record<Next, string> = { hearing: "Marcar nova data", deadline: "Criar prazo", task: "Criar tarefa" };
const DONE_LABEL: Record<Next, string> = { hearing: "Nova audiência marcada.", deadline: "Prazo criado (aguardando validação).", task: "Tarefa criada." };

export function HearingOutcome({
  event,
  saved,
  allowed,
  reminderOn,
  members,
  cases,
  client,
  userId,
  canSettle = false,
}: {
  event: { id: string; title: string; startTime: string; location: string; caseId: string; assigneeId: string };
  saved: HearingOutcomeInput | null;
  allowed: Next[];
  /** O escritório tem lembrete automático de audiência por WhatsApp ligado. */
  reminderOn: boolean;
  members: { id: string; name: string }[];
  cases: { id: string; title: string; number: string | null }[];
  client: { id: string; name: string } | null;
  userId: string;
  canSettle?: boolean;
}) {
  const router = useRouter();
  const [outcome, setOutcome] = React.useState<HearingOutcomeInput["outcome"] | "">(saved?.outcome ?? "");
  const [note, setNote] = React.useState(saved?.note ?? "");
  const [recorded, setRecorded] = React.useState(Boolean(saved));
  const [error, setError] = React.useState<string | null>(null);
  const [next, setNext] = React.useState<Next | null>(null);
  const [created, setCreated] = React.useState<string[]>([]);
  const [pending, start] = React.useTransition();

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await recordHearingOutcomeAction(event.id, { outcome, note }).catch(() => null);
      if (!res?.ok) return setError(res?.message ?? "Não foi possível registrar. Tente novamente.");
      setRecorded(true);
      router.refresh();
    });
  };
  const close = (ok: boolean) => {
    if (ok && next) setCreated((list) => [...list, DONE_LABEL[next]]);
    setNext(null);
    if (ok) router.refresh();
  };
  const clientId = client?.id ?? "";
  const followUp = `Providência da audiência: ${event.title}`.slice(0, 200);

  return (
    <div className="space-y-4">
      <Card>
        <CardBody>
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={recorded}>
              <legend className="mb-2 text-sm font-medium">O que aconteceu?</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {HEARING_OUTCOMES.map((o) => (
                  <label key={o} className="flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/10">
                    <input type="radio" name="outcome" value={o} checked={outcome === o} onChange={() => setOutcome(o)} className="h-4 w-4 accent-primary" />
                    {HEARING_OUTCOME_LABEL[o]}
                  </label>
                ))}
              </div>
            </fieldset>
            <Field label="Observação (opcional)" htmlFor="outcome-note">
              <Textarea id="outcome-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} disabled={recorded} />
            </Field>
            {error ? <Alert tone="error">{error}</Alert> : null}
            {recorded ? (
              <div className="flex flex-wrap items-center gap-3">
                <p role="status" className="text-sm font-medium text-success">Resultado registrado.</p>
                <Button size="sm" variant="ghost" onClick={() => { setRecorded(false); setNext(null); }}>Corrigir</Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={pending} disabled={!outcome}>Salvar resultado</Button>
                <Link href="/agenda" className={buttonVariants({ variant: "ghost" })}>Agora não</Link>
              </div>
            )}
          </form>
        </CardBody>
      </Card>

      {recorded ? (
        <section aria-label="Próximos passos" className="space-y-3">
          <h2 className="text-base font-semibold">E agora?</h2>
          <p className="text-sm text-muted">Nada é criado sem você salvar, e nada é enviado ao cliente por esta tela.</p>
          {created.map((text, i) => <Alert key={i} tone="success">{text}</Alert>)}
          {outcome === "SETTLED" ? (
            event.caseId ? (
              canSettle ? <Link href={`/processos/${event.caseId}?aba=valores#acordo`} className={buttonVariants({})}>Cadastrar as parcelas do acordo</Link> : null
            ) : <p className="text-sm">Para vigiar as parcelas, vincule esta audiência a um processo.</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {allowed.map((n) => <Button key={n} variant={next === n || (!next && outcome === "POSTPONED" && n === "hearing") ? "primary" : "secondary"} aria-pressed={next === n} onClick={() => setNext(n)}>{NEXT_LABEL[n]}</Button>)}
            <Link href="/agenda" className={buttonVariants({ variant: "ghost" })}>{created.length ? "Concluir" : "Nada por enquanto"}</Link>
          </div>
          {next === "hearing" ? (
            <>
              {reminderOn && clientId ? <Alert tone="warning">O lembrete automático de audiência por WhatsApp está ligado: o cliente receberá o lembrete da nova data, como em qualquer audiência.</Alert> : null}
              <EventForm
                kinds={["HEARING"]}
                initial={{ ...EMPTY_EVENT, title: event.title, kind: "HEARING", date: "", startTime: event.startTime || "09:00", location: event.location, caseId: event.caseId, clientId, assigneeId: event.assigneeId }}
                initialClientLabel={client?.name}
                members={members}
                cases={cases}
                onClose={close}
              />
            </>
          ) : null}
          {next === "deadline" ? <DeadlineForm initial={{ ...EMPTY_DEADLINE, title: followUp, caseId: event.caseId, responsibleId: event.assigneeId || userId }} members={members} cases={cases} onClose={close} /> : null}
          {next === "task" ? <TaskForm initial={{ ...EMPTY_TASK, title: followUp, caseId: event.caseId, clientId, assigneeId: event.assigneeId || userId }} initialClientLabel={client?.name} members={members} cases={cases} labels={[]} onClose={close} /> : null}
        </section>
      ) : null}
    </div>
  );
}
