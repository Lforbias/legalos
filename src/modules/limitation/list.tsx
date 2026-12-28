"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { formatYmd } from "@/lib/dates/ymd";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import type { LimitationView } from "@/server/services/limitation.service";
import { closeClockAction, confirmClockAction, recordFactAction } from "./actions";
import { FACT_KINDS, FACT_LABEL, SUGGESTION_BASIS } from "./rules";

type Owner = { leadId: string } | { caseId: string } | { clockId: string };
type Run = (fn: () => Promise<ActionState>, done: () => void) => void;

export function LimitationList({ clocks, newOwner, canRecord, canValidate }: { clocks: LimitationView[]; newOwner: Owner | null; canRecord: boolean; canValidate: boolean }) {
  const router = useRouter();
  const [open, setOpen] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const run: Run = (fn, done) => start(async () => {
    setError(null);
    const r = await safeAction(fn);
    if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível salvar.");
    done();
    router.refresh();
  });
  const close = () => setOpen(null);
  const toggle = (key: string) => { setError(null); setOpen((v) => (v === key ? null : key)); };

  return (
    <div className="space-y-4 text-sm">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {clocks.map((c) => (
        <div key={c.id} className="space-y-2 border-b border-border pb-3 last:border-0 last:pb-0">
          {c.closedKind ? (
            <p className="text-muted">{c.factLabel} em {formatYmd(c.factDate)}: {c.closedKind === "FILED" ? "ação ajuizada" : "não se aplica"}{c.closedNote ? ` — ${c.closedNote}` : ""}.</p>
          ) : (
            <>
              <Badge tone={c.daysLeft === null ? "warning" : c.daysLeft <= 30 ? "danger" : c.daysLeft <= 90 ? "warning" : "neutral"}>{c.text}</Badge>
              <p>{c.factLabel} em {formatYmd(c.factDate)}{c.factNote ? ` — ${c.factNote}` : ""}</p>
              {c.confirmed ? (
                <p className="text-xs text-muted">Data limite {formatYmd(c.deadline!)}, confirmada por {c.confirmedBy}.{c.basis ? ` Base: ${c.basis}` : ""}</p>
              ) : (
                <p className="text-xs text-muted">{c.suggestion ? `${formatYmd(c.suggestion)}. ${SUGGESTION_BASIS}` : "Sem sugestão para este tipo de fato: um advogado precisa informar a data limite."}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {canValidate ? <Button size="sm" variant={c.confirmed ? "ghost" : "primary"} onClick={() => toggle(`ok:${c.id}`)}>{c.confirmed ? "Mudar data limite" : "Confirmar data limite"}</Button> : null}
                {canRecord ? <Button size="sm" variant="ghost" onClick={() => toggle(`fact:${c.id}`)}>Corrigir o fato</Button> : null}
                {canValidate ? <Button size="sm" variant="ghost" onClick={() => toggle(`end:${c.id}`)}>Parar a contagem</Button> : null}
              </div>
              {open === `ok:${c.id}` ? <ConfirmForm clock={c} pending={pending} run={run} done={close} /> : null}
              {open === `fact:${c.id}` ? <FactForm owner={{ clockId: c.id }} clock={c} pending={pending} run={run} done={close} /> : null}
              {open === `end:${c.id}` ? <EndForm id={c.id} pending={pending} run={run} done={close} /> : null}
            </>
          )}
        </div>
      ))}
      {newOwner ? (
        open === "new" ? <FactForm owner={newOwner} pending={pending} run={run} done={close} /> : <Button size="sm" variant="secondary" onClick={() => toggle("new")}>{clocks.length ? "Anotar outro fato" : "Anotar o fato do prazo"}</Button>
      ) : null}
    </div>
  );
}

function FactForm({ owner, clock, pending, run, done }: { owner: Owner; clock?: LimitationView; pending: boolean; run: Run; done: () => void }) {
  const [factKind, setKind] = React.useState<string>(clock?.factKind ?? "TERMINATION");
  const [factDate, setDate] = React.useState(clock?.factDate ?? "");
  const [factNote, setNote] = React.useState(clock?.factNote ?? "");
  const id = React.useId();
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); run(() => recordFactAction(owner, { factKind, factDate, factNote }), done); }}>
      <Field label="Que fato dispara o prazo?" htmlFor={`${id}k`}>
        <Select id={`${id}k`} value={factKind} onChange={(e) => setKind(e.target.value)}>{FACT_KINDS.map((k) => <option key={k} value={k}>{FACT_LABEL[k]}</option>)}</Select>
      </Field>
      <Field label="Data do fato" htmlFor={`${id}d`}><Input id={`${id}d`} type="date" required value={factDate} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label={factKind === "OTHER" ? "O que aconteceu" : "Observação (opcional)"} htmlFor={`${id}n`}><Input id={`${id}n`} maxLength={500} value={factNote} onChange={(e) => setNote(e.target.value)} /></Field>
      {clock?.confirmed ? <p className="text-xs text-warning">Mudar o tipo ou a data do fato apaga a confirmação.</p> : null}
      <div><Button size="sm" type="submit" loading={pending}>Salvar fato</Button></div>
    </form>
  );
}

function ConfirmForm({ clock, pending, run, done }: { clock: LimitationView; pending: boolean; run: Run; done: () => void }) {
  const [deadline, setDeadline] = React.useState(clock.effective ?? "");
  const [basis, setBasis] = React.useState(clock.basis ?? "");
  const id = React.useId();
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); run(() => confirmClockAction(clock.id, { deadline, basis }), done); }}>
      <Field label="Data limite para ajuizar" htmlFor={`${id}d`}><Input id={`${id}d`} type="date" required value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
      <Field label="Base considerada (opcional)" htmlFor={`${id}b`}><Input id={`${id}b`} maxLength={500} value={basis} onChange={(e) => setBasis(e.target.value)} /></Field>
      <div><Button size="sm" type="submit" loading={pending}>Confirmo esta data</Button></div>
    </form>
  );
}

function EndForm({ id: clockId, pending, run, done }: { id: string; pending: boolean; run: Run; done: () => void }) {
  const [kind, setKind] = React.useState("FILED");
  const [note, setNote] = React.useState("");
  const id = React.useId();
  return (
    <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); run(() => closeClockAction(clockId, { kind, note }), done); }}>
      <Field label="Por que parar?" htmlFor={`${id}k`}>
        <Select id={`${id}k`} value={kind} onChange={(e) => setKind(e.target.value)}><option value="FILED">A ação já foi ajuizada</option><option value="DISMISSED">Não se aplica</option></Select>
      </Field>
      <Field label={kind === "FILED" ? "Número ou observação (opcional)" : "Motivo"} htmlFor={`${id}n`}><Input id={`${id}n`} maxLength={500} required={kind === "DISMISSED"} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div><Button size="sm" type="submit" variant="danger" loading={pending}>Parar a contagem</Button></div>
    </form>
  );
}
