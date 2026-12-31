"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { fittingPlan } from "@/lib/admin/sales";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { addIdeaAction, addNoteAction, markOabAction, removeIdeaAction, removeNoteAction, retireInstallAction, setRenewalAction } from "./wave8-actions";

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

const day = (d: Date) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "UTC" });

function DatedList({ items, placeholder, button, onAdd, onRemove }: { items: { id: string; on: Date; text: string }[]; placeholder: string; button: string; onAdd: (text: string, on: string) => Promise<ActionState>; onRemove: (id: string) => Promise<ActionState> }) {
  const { run, pending, error } = useRun();
  const [on, setOn] = React.useState("");
  const [value, setValue] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {items.map((i) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span><span className="tabular-nums text-muted">{day(i.on)}</span> {i.text}</span><Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => onRemove(i.id))}>Apagar</Button></li>)}
      </ul>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run(() => onAdd(value, on), () => { setValue(""); setOn(""); }); }}>
        <Input aria-label="Data" type="date" required value={on} onChange={(e) => setOn(e.target.value)} className="w-44" />
        <Input aria-label={placeholder} placeholder={placeholder} required maxLength={160} value={value} onChange={(e) => setValue(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" size="sm" variant="secondary" loading={pending}>{button}</Button>
      </form>
    </div>
  );
}

export function AdminNotes({ items }: { items: { id: string; on: Date; text: string }[] }) {
  return <DatedList items={items} placeholder="O que aconteceu. Ex.: mudamos o preço" button="Anotar" onAdd={(t, on) => addNoteAction(on, t)} onRemove={removeNoteAction} />;
}
export function IdeaCalendar({ items }: { items: { id: string; on: Date; text: string }[] }) {
  return <DatedList items={items} placeholder="Título da pauta" button="Agendar" onAdd={addIdeaAction} onRemove={removeIdeaAction} />;
}

export function OabList({ items }: { items: { userId: string; name: string; oab: string }[] }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-2 p-4 text-sm">
      {error}
      {items.length === 0 ? <p className="text-muted">Nenhuma inscrição esperando conferência.</p> : (
        <ul className="divide-y divide-border">
          {items.map((i) => <li key={i.userId} className="flex flex-wrap items-center justify-between gap-2 py-1"><span>{i.name} <span className="text-muted">OAB {i.oab}</span></span><span className="flex gap-2"><a className="underline" href="https://cna.oab.org.br/" target="_blank" rel="noopener noreferrer">Abrir o CNA</a><Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => markOabAction(i.userId))}>Conferida</Button></span></li>)}
        </ul>
      )}
    </div>
  );
}

export function RetireButton({ id, label }: { id: string; label: string }) {
  const { run, pending, error } = useRun();
  return <span>{error}<Button size="sm" variant="ghost" loading={pending} onClick={() => { if (window.confirm(`Aposentar “${label}”? A credencial é revogada e o computador para de funcionar até ser pareado de novo.`)) run(() => retireInstallAction(id)); }}>Aposentar</Button></span>;
}

export function RenewalStage({ id, stage, stages }: { id: string; stage: string; stages: Record<string, string> }) {
  const { run, pending, error } = useRun();
  return (
    <span>
      {error}
      <Select aria-label="Etapa da renovação" disabled={pending} value={stage} onChange={(e) => e.target.value && run(() => setRenewalAction(id, e.target.value))} className="w-40">
        <option value="">Sem andamento</option>
        {Object.entries(stages).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select>
    </span>
  );
}

export function WhichPlan({ plans }: { plans: { name: string; priceCents: number | null; maxUsers: number | null }[] }) {
  const [users, setUsers] = React.useState("");
  const fit = fittingPlan(plans, Number(users));
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <Input aria-label="Quantas pessoas vão usar" placeholder="Quantas pessoas?" inputMode="numeric" value={users} onChange={(e) => setUsers(e.target.value)} className="w-44" />
      <p role="status" className="text-muted">{!users ? "Digite o tamanho da equipe." : fit ? `${fit.name}: ${(fit.priceCents! / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} por mês${fit.maxUsers ? ` (até ${fit.maxUsers} pessoas)` : ""}.` : "Nenhum plano com preço comporta esse número."}</p>
    </div>
  );
}
