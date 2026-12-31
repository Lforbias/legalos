"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { backToQueueAction, deleteViewAction, requestChangeAction, reviewProposalAction, saveViewAction, setScoreAction, tagFilteredAction } from "./wave5-actions";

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

export function SavedViews({ views, query, filter, count }: { views: { name: string; query: string }[]; query: string; filter: Record<string, string | undefined>; count: number }) {
  const { run, pending, error } = useRun();
  const [name, setName] = React.useState("");
  const [tag, setTag] = React.useState("");
  if (!views.length && !query) return null;
  return (
    <div className="mb-4 space-y-2 text-sm">
      {error}
      {views.length ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Listas salvas">
          <span className="text-muted">Listas salvas:</span>
          {views.map((v) => (
            <span key={v.name} className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1">
              <Link href={`/admin/escritorios?${v.query}`} className="hover:underline">{v.name}</Link>
              <button type="button" aria-label={`Apagar a lista ${v.name}`} className="text-muted" onClick={() => run(() => deleteViewAction(v.name))}>×</button>
            </span>
          ))}
        </div>
      ) : null}
      {query ? (
        <div className="flex flex-wrap gap-4">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(() => saveViewAction(name, query), () => setName("")); }}>
            <Input aria-label="Nome da lista" placeholder="Nome para este filtro" required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className="w-52" />
            <Button type="submit" size="sm" variant="secondary" loading={pending}>Salvar lista</Button>
          </form>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (window.confirm(`Colocar a etiqueta “${tag}” nos ${count} escritórios desta lista?`)) run(() => tagFilteredAction(filter, tag), () => setTag("")); }}>
            <Input aria-label="Etiqueta para todos da lista" placeholder="Etiqueta para todos" required maxLength={24} value={tag} onChange={(e) => setTag(e.target.value)} className="w-48" />
            <Button type="submit" size="sm" variant="secondary" loading={pending} disabled={count === 0}>Etiquetar {count}</Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

export function ScoreControl({ id, impact, effort }: { id: string; impact: number | null; effort: number | null }) {
  const { run, pending, error } = useRun();
  const [i, setI] = React.useState(impact ? String(impact) : "");
  const [e, setE] = React.useState(effort ? String(effort) : "");
  const change = (nextI: string, nextE: string) => {
    setI(nextI);
    setE(nextE);
    if (nextI && nextE) run(() => setScoreAction(id, Number(nextI), Number(nextE)));
  };
  const options = [["1", "baixo"], ["2", "médio"], ["3", "alto"]] as const;
  return (
    <div className="space-y-1">
      {error}
      <div className="flex gap-2">
        <Select aria-label="Impacto" disabled={pending} value={i} onChange={(ev) => change(ev.target.value, e)}><option value="">Impacto…</option>{options.map(([v, l]) => <option key={v} value={v}>Impacto {l}</option>)}</Select>
        <Select aria-label="Esforço" disabled={pending} value={e} onChange={(ev) => change(i, ev.target.value)}><option value="">Esforço…</option>{options.map(([v, l]) => <option key={v} value={v}>Esforço {l}</option>)}</Select>
      </div>
    </div>
  );
}

export function ChangeRequestForm({ id }: { id: string }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState("");
  return (
    <details className="text-xs">
      <summary className="cursor-pointer select-none">Pedir ajuste</summary>
      <div className="mt-2 space-y-2">
        {error}
        <Textarea aria-label="O que precisa mudar" rows={3} maxLength={2000} value={value} onChange={(e) => setValue(e.target.value)} placeholder="O que precisa mudar antes de aprovar" />
        <Button size="sm" variant="secondary" loading={pending} disabled={value.trim().length < 5} onClick={() => run(() => requestChangeAction(id, value))}>Enviar pedido</Button>
      </div>
    </details>
  );
}

export function BackToQueueButton({ id }: { id: string }) {
  const { run, pending, error } = useRun();
  return <div>{error}<Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => backToQueueAction(id))}>Voltar para a fila</Button></div>;
}

export function ReviewForm({ id }: { id: string }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState("");
  return (
    <form className="flex w-full flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); run(() => reviewProposalAction(id, value)); }}>
      {error}
      <Input aria-label="O que aconteceu" required maxLength={2000} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Deu o resultado esperado?" className="min-w-0 flex-1" />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>Registrar</Button>
    </form>
  );
}
