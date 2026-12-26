"use client";

import * as React from "react";
import { Check, RotateCcw, Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { calculateDeadline } from "@/lib/deadlines/calculator";
import { DEADLINE_KINDS } from "@/modules/deadlines/schemas";
import { useRun } from "@/modules/kanban/use-run";
import { concludeCentralAction, discardCentralAction, reopenCentralAction } from "./central-actions";
import { useConflictCheck } from "@/modules/agenda/conflict-check";
import { addTreatmentAction, type TreatmentInput } from "./central-notice-actions";

type Member = { id: string; name: string | null };

/** Concluir, descartar (com motivo) e reabrir, no topo da tela da publicação. */
export function NoticeStatusActions({ noticeId, open }: { noticeId: string; open: boolean }) {
  const { run, pending, error, done } = useRun();
  const [discarding, setDiscarding] = React.useState(false);
  const [reason, setReason] = React.useState("");
  if (!open) {
    return (
      <div className="flex flex-col items-end gap-2">
        <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => reopenCentralAction(noticeId), "Publicação reaberta.")}><RotateCcw className="h-4 w-4" aria-hidden />Reabrir</Button>
        {error ? <Alert tone="error">{error}</Alert> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex gap-2">
        <Button size="sm" variant="danger" disabled={pending} onClick={() => setDiscarding((v) => !v)}><Trash2 className="h-4 w-4" aria-hidden />Descartar</Button>
        <Button size="sm" loading={pending} onClick={() => run(() => concludeCentralAction([noticeId]), "Publicação concluída.")}><Check className="h-4 w-4" aria-hidden />Concluir</Button>
      </div>
      {discarding ? (
        <div className="w-80 rounded-lg border border-danger/40 bg-danger-bg/40 p-3 text-left">
          <label htmlFor="notice-discard-reason" className="text-xs text-muted">Motivo do descarte (opcional)</label>
          <Input id="notice-discard-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: homônimo, publicação repetida" />
          <Button className="mt-2" size="sm" variant="danger" loading={pending} onClick={() => run(() => discardCentralAction([noticeId], reason || undefined), "Publicação descartada.", () => setDiscarding(false))}>Confirmar descarte</Button>
        </div>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {done ? <Alert tone="success">{done}</Alert> : null}
    </div>
  );
}

const TABS = [
  { key: "prazo", label: "Prazo", needsCase: true },
  { key: "audiencia", label: "Audiência", needsCase: false },
  { key: "tarefa", label: "Tarefa", needsCase: false },
  { key: "evento", label: "Evento", needsCase: false },
  { key: "historico", label: "Histórico manual", needsCase: true },
  { key: "comentario", label: "Comentário", needsCase: false },
] as const;
type TabKey = (typeof TABS)[number]["key"];

/** Tratamentos da publicação: cada um vira o item de verdade (prazo, agenda, tarefa, histórico) ligado ao processo. */
export type DeadlineSuggestion = { days: number | null; countType: "BUSINESS" | "CALENDAR" | null; kind: string; actLabel: string | null; basis: string | null; requirement: string; fromText: boolean };

export function TreatmentPanel({ noticeId, hasCase, startDate, members, defaultTitle, suggestion, court, responsibleId, canValidate = false, open = false }: { canValidate?: boolean; open?: boolean; noticeId: string; hasCase: boolean; startDate: string | null; members: Member[]; defaultTitle: string; suggestion?: DeadlineSuggestion | null; court?: string | null; responsibleId?: string | null }) {
  const [tab, setTab] = React.useState<TabKey>(hasCase ? "prazo" : "tarefa");
  const { run, pending, error, done } = useRun();
  const formRef = React.useRef<HTMLFormElement>(null);
  const conflicts = useConflictCheck();
  const current = TABS.find((t) => t.key === tab)!;
  const blocked = current.needsCase && !hasCase;

  // prazo: cálculo auxiliar a partir da publicação
  const [days, setDays] = React.useState(suggestion?.days ? String(suggestion.days) : "");
  const [countType, setCountType] = React.useState<"BUSINESS" | "CALENDAR">(suggestion?.countType ?? "BUSINESS");
  const [start, setStart] = React.useState(startDate ?? "");
  const [dueOverride, setDue] = React.useState<string | null>(null);
  const calc = React.useMemo(() => {
    const n = Number(days);
    if (!start || !Number.isInteger(n) || n < 1 || n > 3650) return null;
    try { return calculateDeadline({ startDate: start, days: n, countType, forensic: true, court: court ?? null }); } catch { return null; }
  }, [days, countType, start, court]);
  const due = dueOverride ?? calc?.dueDate ?? "";
  const calcNote = calc?.note ?? "";

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) ?? "");
    let input: TreatmentInput;
    const validate = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "validate";
    if (tab === "prazo") input = { tipo: "prazo", validate, conclude: f.get("conclude") === "on", title: v("title"), kind: v("kind"), startDate: days ? start : "", days, countType: days ? countType : "", dueDate: due, internalDueDate: v("internalDueDate"), responsibleId: v("responsibleId"), notes: v("notes"), calculationNote: days ? calcNote : "" };
    else if (tab === "tarefa") input = { tipo: "tarefa", title: v("title"), description: v("description"), dueDate: v("dueDate"), assigneeId: v("assigneeId"), priority: (v("priority") || "NORMAL") as "NORMAL" };
    else if (tab === "audiencia" || tab === "evento") input = { tipo: tab, title: v("title"), date: v("date"), allDay: f.get("allDay") === "on", startTime: v("startTime"), endTime: v("endTime"), location: v("location"), description: v("description"), assigneeId: v("assigneeId") };
    else if (tab === "historico") input = { tipo: "historico", title: v("title"), description: v("description"), occurredAt: v("occurredAt") };
    else input = { tipo: "comentario", body: v("body") };
    const concluding = input.tipo === "prazo" && input.conclude;
    const save = () => run(() => addTreatmentAction(noticeId, input), `${current.label} registrado(a).${concluding ? " Publicação concluída." : ""}`, () => { formRef.current?.reset(); setDays(""); setDue(null); });
    if (input.tipo !== "audiencia" && input.tipo !== "evento") return save();
    void conflicts.confirm({ date: input.date ?? "", allDay: input.allDay ?? false, startTime: input.startTime ?? "", endTime: input.endTime ?? "", userIds: input.assigneeId ? [input.assigneeId] : [] }).then((ok) => { if (ok) save(); });
  };

  const memberSelect = (name: string, label: string) => (
    <Field label={label} htmlFor={`t-${name}`}>
      <Select id={`t-${name}`} name={name} defaultValue={responsibleId && members.some((m) => m.id === responsibleId) ? responsibleId : ""}>
        <option value="">Ninguém em especial</option>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name ?? "Sem nome"}</option>)}
      </Select>
    </Field>
  );

  return (
    <div className="space-y-3">
      {conflicts.dialog}
      <div role="tablist" aria-label="Tipo de tratamento" className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button key={t.key} role="tab" type="button" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={`rounded-lg border px-3 py-1.5 text-sm ${tab === t.key ? "border-primary bg-primary/10 font-medium text-primary-text" : "border-border hover:bg-surface-2"}`}>{t.label}</button>
        ))}
      </div>
      {blocked ? (
        <Alert tone="warning">Para criar {current.label.toLowerCase()}, vincule antes a publicação a um processo.</Alert>
      ) : (
        <form ref={formRef} key={tab} onSubmit={submit} className="grid gap-3 md:grid-cols-2">
          {tab === "prazo" ? (
            <>
              {suggestion ? (
                <div className="rounded-lg border border-primary/30 bg-info-bg p-3 text-sm md:col-span-2">
                  <p className="font-medium">Sugestão automática: {suggestion.requirement}</p>
                  {suggestion.days ? (
                    <p className="mt-1 text-xs text-muted">{suggestion.actLabel ?? "Prazo"}: {suggestion.days} {suggestion.countType === "CALENDAR" ? "dias corridos" : "dias úteis"}{suggestion.fromText ? " (número de dias escrito na publicação)" : suggestion.basis ? ` (${suggestion.basis})` : ""}. Já preenchido abaixo; confira e ajuste se precisar.</p>
                  ) : <p className="mt-1 text-xs text-muted">A publicação não diz o número de dias: preencha abaixo.</p>}
                </div>
              ) : null}
              <Field label="Título" htmlFor="t-title"><Input id="t-title" name="title" required minLength={3} defaultValue={`${suggestion?.actLabel ?? "Manifestação"} — ${defaultTitle}`.slice(0, 200)} /></Field>
              <Field label="Tipo de prazo" htmlFor="t-kind"><Select id="t-kind" name="kind" defaultValue={suggestion?.kind ?? "Manifestação"}>{DEADLINE_KINDS.map((k) => <option key={k}>{k}</option>)}</Select></Field>
              <Field label="Início da contagem" htmlFor="t-start" hint="Data da publicação; o dia do início não conta."><Input id="t-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Dias" htmlFor="t-days"><Input id="t-days" inputMode="numeric" value={days} onChange={(e) => { setDays(e.target.value.replace(/\D/g, "")); setDue(null); }} placeholder="Ex.: 15" /></Field>
                <Field label="Contagem" htmlFor="t-count"><Select id="t-count" value={countType} onChange={(e) => setCountType(e.target.value as "BUSINESS")}><option value="BUSINESS">Dias úteis</option><option value="CALENDAR">Dias corridos</option></Select></Field>
              </div>
              <Field label="Data fatal" htmlFor="t-due" hint={days ? "Considera fins de semana, feriados nacionais e forenses conhecidos e o recesso; confira feriados municipais e portarias do tribunal." : undefined}><Input id="t-due" type="date" required value={due} onChange={(e) => setDue(e.target.value)} /></Field>
              <Field label="Prazo interno (opcional)" htmlFor="t-internal"><Input id="t-internal" type="date" name="internalDueDate" /></Field>
              {memberSelect("responsibleId", "Responsável")}
              <Field label="Observações" htmlFor="t-notes"><Textarea id="t-notes" name="notes" rows={2} /></Field>
              {calc ? (
                <details className="rounded-lg border border-border p-2 text-xs md:col-span-2">
                  <summary className="cursor-pointer font-medium">Como a data foi calculada</summary>
                  <p className="mt-1 whitespace-pre-line text-muted">{calc.note}</p>
                </details>
              ) : null}
              {open ? <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" name="conclude" defaultChecked className="h-4 w-4 accent-primary" /> Concluir a publicação ao salvar</label> : null}
              <p className="text-xs text-muted md:col-span-2">{canValidate ? "Confira a data antes de usar “Salvar e validar”. Só “Salvar prazo” deixa como rascunho." : "O prazo entra como rascunho e precisa ser validado por quem tem essa permissão."}</p>
            </>
          ) : null}
          {tab === "tarefa" ? (
            <>
              <Field label="Título" htmlFor="t-title"><Input id="t-title" name="title" required minLength={3} /></Field>
              <Field label="Data" htmlFor="t-due"><Input id="t-due" type="date" name="dueDate" /></Field>
              {memberSelect("assigneeId", "Responsável")}
              <Field label="Prioridade" htmlFor="t-prio"><Select id="t-prio" name="priority" defaultValue="NORMAL"><option value="LOW">Baixa</option><option value="NORMAL">Normal</option><option value="HIGH">Alta</option><option value="URGENT">Urgente</option></Select></Field>
              <div className="md:col-span-2"><Field label="Descrição" htmlFor="t-desc"><Textarea id="t-desc" name="description" rows={3} /></Field></div>
            </>
          ) : null}
          {tab === "audiencia" || tab === "evento" ? (
            <>
              <Field label="Título" htmlFor="t-title"><Input id="t-title" name="title" required minLength={3} defaultValue={tab === "audiencia" ? "Audiência" : ""} /></Field>
              <Field label="Data" htmlFor="t-date"><Input id="t-date" type="date" name="date" required /></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Início" htmlFor="t-st"><Input id="t-st" type="time" name="startTime" /></Field>
                <Field label="Fim" htmlFor="t-et"><Input id="t-et" type="time" name="endTime" /></Field>
              </div>
              <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="allDay" /> Dia inteiro</label>
              <Field label={tab === "audiencia" ? "Local ou link" : "Local"} htmlFor="t-loc"><Input id="t-loc" name="location" /></Field>
              {memberSelect("assigneeId", "Responsável")}
              <div className="md:col-span-2"><Field label="Descrição" htmlFor="t-desc"><Textarea id="t-desc" name="description" rows={2} /></Field></div>
            </>
          ) : null}
          {tab === "historico" ? (
            <>
              <Field label="Título" htmlFor="t-title"><Input id="t-title" name="title" defaultValue={defaultTitle.slice(0, 120)} /></Field>
              <Field label="Data" htmlFor="t-occ"><Input id="t-occ" type="date" name="occurredAt" defaultValue={startDate ?? ""} /></Field>
              <div className="md:col-span-2"><Field label="O que registrar no histórico do processo" htmlFor="t-desc"><Textarea id="t-desc" name="description" rows={3} required minLength={2} /></Field></div>
            </>
          ) : null}
          {tab === "comentario" ? (
            <div className="md:col-span-2"><Field label="Comentário interno (fica só na publicação)" htmlFor="t-body"><Textarea id="t-body" name="body" rows={3} required minLength={2} /></Field></div>
          ) : null}
          <div className="flex items-center gap-3 md:col-span-2">
            {tab === "prazo" && canValidate ? <Button type="submit" value="validate" size="sm" loading={pending}>Salvar e validar</Button> : null}
            <Button type="submit" size="sm" variant={tab === "prazo" && canValidate ? "secondary" : undefined} loading={pending}>Salvar {current.label.toLowerCase()}</Button>
            {error ? <span className="text-sm text-danger" role="alert">{error}</span> : null}
            {done ? <span className="text-sm text-success" role="status">{done}</span> : null}
          </div>
        </form>
      )}
    </div>
  );
}
