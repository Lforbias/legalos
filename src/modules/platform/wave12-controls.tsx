"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { ADMIN_ROLES, TOUR_STEPS } from "@/lib/admin/wave12";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { fillDemoAction, requestDiagnosticAction, sampleAction, setNudgesAction, setRoleAction, setTourAction, tourStepAction } from "./wave12-actions";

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

export function RoleSelect({ userId, role, canChange }: { userId: string; role: string; canChange: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <span className="flex items-center gap-2">
      {error}
      <Select aria-label="Papel no painel" value={role} disabled={pending || !canChange} className="h-8 w-40 text-xs" onChange={(e) => run(() => setRoleAction(userId, e.target.value))}>
        {Object.entries(ADMIN_ROLES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </Select>
    </span>
  );
}

export function DemoFill({ offices }: { offices: { id: string; name: string }[] }) {
  const { run, pending, error } = useRun();
  const [org, setOrg] = React.useState("");
  const [done, setDone] = React.useState(false);
  if (!offices.length) return <p className="text-muted">Marque um escritório como conta de teste para usar como demonstração.</p>;
  return (
    <div className="space-y-2">
      {error}
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Escritório de demonstração" value={org} onChange={(e) => { setOrg(e.target.value); setDone(false); }} className="w-full sm:w-64">
          <option value="">Escolha a conta de teste</option>
          {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </Select>
        <Button size="sm" loading={pending} disabled={!org} onClick={() => run(() => fillDemoAction(org), () => setDone(true))}>Recriar o exemplo</Button>
        {done ? <span className="text-success">Pronto.</span> : null}
      </div>
    </div>
  );
}

export function Switch({ kind, on, label }: { kind: "tour" | "nudges"; on: boolean; label: string }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-1">
      {error}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={on} disabled={pending} onChange={(e) => run(() => (kind === "tour" ? setTourAction : setNudgesAction)(e.target.checked))} /> {label}</label>
    </div>
  );
}

export function DiagnosticButton({ id, waiting }: { id: string; waiting: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <span className="flex items-center gap-2">
      {error}
      <Button size="sm" variant="ghost" loading={pending} disabled={waiting} onClick={() => run(() => requestDiagnosticAction(id))}>{waiting ? "Esperando o computador" : "Pedir diagnóstico"}</Button>
    </span>
  );
}

export function SampleButtons({ has }: { has: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      {error}
      <p className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 text-muted">{has ? "Há um cliente e um processo de exemplo, marcados com “Exemplo”." : "Quer experimentar antes de cadastrar os seus? Criamos um cliente e um processo fictícios."}</span>
        <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => sampleAction(!has))}>{has ? "Remover o exemplo" : "Criar exemplo"}</Button>
      </p>
    </div>
  );
}

export function Tour() {
  const [step, setStep] = React.useState<number | null>(0);
  React.useEffect(() => {
    if (step !== null) void safeAction(() => tourStepAction(step));
  }, [step]);
  if (step === null) return null;
  const s = TOUR_STEPS[step]!;
  const last = step === TOUR_STEPS.length - 1;
  return (
    <div role="region" aria-label="Passeio pelas telas" className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="text-xs text-muted">Passeio · {step + 1} de {TOUR_STEPS.length}</p>
      <p><strong>{s.title}.</strong> {s.text} <Link href={s.href} className="underline">Abrir</Link></p>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => setStep(last ? null : step + 1)}>{last ? "Terminar" : "Próximo"}</Button>
        {last ? null : <Button size="sm" variant="ghost" onClick={() => setStep(null)}>Fechar</Button>}
      </div>
    </div>
  );
}
