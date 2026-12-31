"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form";
import { OVERVIEW_SECTIONS, TEAM_SIZES } from "@/lib/admin/wave9";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { addIdeaAction } from "./wave8-actions";
import { priceAnswerAction, setApiLimitAction, setHiddenSectionsAction, setMinimumAgentVersionAction, setRoutineGoalAction } from "./wave9-actions";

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

export function ApiLimitForm({ offices, limits }: { offices: { id: string; name: string }[]; limits: { organizationId: string; office: string; perMinute: number }[] }) {
  const { run, pending, error } = useRun();
  const [org, setOrg] = React.useState("");
  const [value, setValue] = React.useState("");
  return (
    <div className="space-y-2 text-sm">
      {error}
      <ul className="divide-y divide-border">
        {limits.map((l) => (
          <li key={l.organizationId} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span>{l.office}: {l.perMinute} por minuto</span>
            <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setApiLimitAction(l.organizationId, 0))}>Voltar ao padrão</Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Escritório" value={org} onChange={(e) => setOrg(e.target.value)} className="w-full sm:w-64">
          <option value="">Escolha o escritório</option>
          {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <Input aria-label="Chamadas por minuto" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} placeholder="Por minuto (1 a 120)" className="w-full sm:w-48" />
        <Button size="sm" loading={pending} disabled={!org || !value} onClick={() => run(() => setApiLimitAction(org, Number(value)), () => setValue(""))}>Limitar</Button>
      </div>
    </div>
  );
}

export function RoutineGoal({ job, label, goal }: { job: string; label: string; goal: number | null }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(goal === null ? "" : String(goal));
  return (
    <span className="flex items-center gap-2">
      {error}
      <Input aria-label={`Meta de ${label} em %`} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Meta %" className="h-8 w-24" />
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setRoutineGoalAction(job, Number(value.replace(",", ".")) || 0))}>Salvar</Button>
    </span>
  );
}

export function SectionPicker({ hidden }: { hidden: string[] }) {
  const { run, pending, error } = useRun();
  return (
    <details className="mb-4 text-sm">
      <summary className="cursor-pointer select-none text-muted">Escolher o que aparece nesta tela</summary>
      {error}
      <fieldset className="mt-2 flex flex-wrap gap-4" disabled={pending}>
        <legend className="sr-only">Seções da visão geral</legend>
        {Object.entries(OVERVIEW_SECTIONS).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2">
            <input type="checkbox" className="h-4 w-4" checked={!hidden.includes(k)} onChange={(e) => run(() => setHiddenSectionsAction(e.target.checked ? hidden.filter((h) => h !== k) : [...hidden, k]))} />
            {label}
          </label>
        ))}
      </fieldset>
    </details>
  );
}

export function MinimumVersionForm({ minimum }: { minimum: string | null }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(minimum ?? "");
  return (
    <div className="space-y-2">
      {error}
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Versão mínima do agente" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Versão mínima (ex.: 2.1.0)" className="w-full sm:w-56" />
        <Button size="sm" loading={pending} onClick={() => run(() => setMinimumAgentVersionAction(value))}>Salvar</Button>
      </div>
    </div>
  );
}

/** O título é escrito por quem administra: o texto do reporte pode ter dados do escritório e não é copiado. */
export function ReportToArticle() {
  const { run, pending, error } = useRun();
  const [title, setTitle] = React.useState("");
  const [done, setDone] = React.useState(false);
  return (
    <details className="text-xs">
      <summary className="cursor-pointer select-none text-muted">Virar pauta de ajuda</summary>
      <div className="mt-1 space-y-1">
        {error}
        <Input aria-label="Título da pauta de ajuda" value={title} onChange={(e) => { setTitle(e.target.value); setDone(false); }} placeholder="Título do artigo" />
        <Button size="sm" variant="secondary" loading={pending} disabled={title.trim().length < 5} onClick={() => run(() => addIdeaAction(`Ajuda: ${title.trim()}`.slice(0, 160), new Date().toISOString().slice(0, 10)), () => { setTitle(""); setDone(true); })}>Criar pauta</Button>
        {done ? <p className="text-success">Pauta criada no calendário, em Conteúdo.</p> : null}
      </div>
    </details>
  );
}

const QUESTIONS = [
  ["tooCheap", "A partir de que valor mensal você desconfiaria da qualidade, de tão barato?"],
  ["cheap", "Que valor mensal seria uma boa compra?"],
  ["expensive", "Que valor mensal já é caro, mas você ainda pensaria?"],
  ["tooExpensive", "A partir de que valor mensal você não contrataria?"],
] as const;

export function PriceSurveyForm() {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState<Record<string, string>>({ tooCheap: "", cheap: "", expensive: "", tooExpensive: "", teamSize: "", website: "" });
  const [sent, setSent] = React.useState(false);
  const set = (k: string, x: string) => setV((o) => ({ ...o, [k]: x }));
  if (sent) return <Alert tone="success">Resposta registrada. Obrigado!</Alert>;
  return (
    <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); run(() => priceAnswerAction({ tooCheap: Number(v.tooCheap), cheap: Number(v.cheap), expensive: Number(v.expensive), tooExpensive: Number(v.tooExpensive), teamSize: v.teamSize!, website: v.website! }), () => setSent(true)); }}>
      {error}
      {QUESTIONS.map(([k, q]) => (
        <label key={k} className="block">
          <span className="mb-1 block">{q}</span>
          <Input required inputMode="numeric" value={v[k]} onChange={(e) => set(k, e.target.value.replace(/\D/g, ""))} placeholder="R$ por mês" />
        </label>
      ))}
      <label className="block">
        <span className="mb-1 block">Quantas pessoas usariam no escritório?</span>
        <Select required value={v.teamSize} onChange={(e) => set("teamSize", e.target.value)}>
          <option value="">Escolha</option>
          {TEAM_SIZES.map((t) => <option key={t} value={t}>{t}</option>)}
        </Select>
      </label>
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={v.website} onChange={(e) => set("website", e.target.value)} />
      <Button type="submit" loading={pending}>Enviar resposta</Button>
    </form>
  );
}
