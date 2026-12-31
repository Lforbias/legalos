"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { setActivationMilestoneAction, setDailyDigestAction, setTestAccountAction } from "./metrics-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
      if (!r.offline) router.refresh();
    });
  };
  return { run, pending, error };
}

export function TestAccountControl({ orgId, isTest }: { orgId: string; isTest: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <div className="mt-2 space-y-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setTestAccountAction(orgId, !isTest))}>
        {isTest ? "Voltar a contar nos números" : "Marcar como conta de teste"}
      </Button>
    </div>
  );
}

export function MilestoneForm({ options, current }: { options: [string, string][]; current: string | null }) {
  const { run, pending, error } = useRun();
  const [value, setValue] = React.useState(current ?? "");
  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="milestone" className="sr-only">Marco</label>
        <Select id="milestone" value={value} onChange={(e) => setValue(e.target.value)} className="w-full sm:w-96">
          <option value="">Escolha a ação…</option>
          {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Button size="sm" loading={pending} disabled={!value || value === current} onClick={() => run(() => setActivationMilestoneAction(value))}>Salvar</Button>
      </div>
    </div>
  );
}

export function DailyDigestToggle({ enabled }: { enabled: boolean }) {
  const { run, pending, error } = useRun();
  return (
    <div className="space-y-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => setDailyDigestAction(!enabled))}>
        {enabled ? "Desligar resumo" : "Ligar resumo"}
      </Button>
    </div>
  );
}
