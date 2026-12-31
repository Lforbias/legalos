"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { confirmAccessReviewAction, saveRunbookAction, setMaintenanceAction } from "./ops-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else router.refresh();
    });
  };
  return { run, pending, error: error ? <Alert tone="error">{error}</Alert> : null };
}

export function MaintenanceControl({ paused }: { paused: boolean }) {
  const { run, pending, error } = useRun();
  const [hours, setHours] = React.useState("1");
  if (paused) return <div>{error}<Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => setMaintenanceAction(0))}>Encerrar a pausa</Button></div>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {error}
      <Select aria-label="Duração da pausa" value={hours} onChange={(e) => setHours(e.target.value)} className="w-32">
        {[1, 2, 4, 8, 24].map((h) => <option key={h} value={h}>{h} h</option>)}
      </Select>
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setMaintenanceAction(Number(hours)))}>Pausar os e-mails de alerta</Button>
    </div>
  );
}

export function RunbookForm({ kind, steps }: { kind: string; steps: string }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(steps);
  return (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer select-none">{steps ? "Ver o passo a passo" : "Escrever o passo a passo"}</summary>
      <div className="mt-2 space-y-2">
        {error}
        <Textarea aria-label="Passo a passo" rows={4} maxLength={4000} value={value} onChange={(e) => setValue(e.target.value)} placeholder="O que conferir e como resolver" />
        <Button size="sm" variant="secondary" loading={pending} disabled={value === steps} onClick={() => run(() => saveRunbookAction(kind, value))}>Salvar</Button>
      </div>
    </details>
  );
}

export function AccessReviewButton() {
  const { run, pending, error } = useRun();
  return <div>{error}<Button size="sm" variant="secondary" loading={pending} onClick={() => run(confirmAccessReviewAction)}>Confirmei esta lista</Button></div>;
}

/** Caixa de busca do topo; a tecla “/” leva o cursor até ela. */
export function AdminSearchBox() {
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || t.isContentEditable) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <form action="/admin/busca" method="get" role="search" className="ml-auto hidden md:block">
      <Input ref={ref} name="q" aria-label="Buscar escritório ou pessoa" placeholder="Buscar ( / )" className="w-56" />
    </form>
  );
}
