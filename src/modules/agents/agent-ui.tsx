"use client";

import { AI_UNAVAILABLE } from "@/lib/ai/unavailable";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { useRun } from "@/modules/kanban/use-run";
import { setFeatureAction } from "@/modules/rute/actions";
import { cancelAgentRunAction, refreshAgentRunAction, startAgentRunAction } from "./actions";

export type RunStepItem = { id: string; label: string | null; setor: string; tool: string; policy: string; status: string; proposalId: string | null; resultId: string | null; error: { code: string; message: string } | null };
export type RunItem = { id: string; goal: string | null; state: string; summary: string | null; channel: string; createdAt: string; steps: RunStepItem[] };

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const RUN_STATE: Record<string, [string, Tone]> = {
  PLANNING: ["Planejando", "info"], OPEN: ["Na fila", "info"], RUNNING: ["Executando", "info"], WAITING_APPROVAL: ["Aguardando aprovação", "warning"],
  DONE: ["Concluída", "success"], FAILED: ["Não concluída", "danger"], CANCELED: ["Cancelada", "neutral"],
};
const STEP_STATE: Record<string, [string, Tone]> = {
  PENDING: ["Na fila", "neutral"], DONE: ["Feita", "success"], WAITING_APPROVAL: ["Aguardando aprovação", "warning"], FAILED: ["Falhou", "danger"], SKIPPED: ["Pulada", "neutral"], CANCELED: ["Cancelada", "neutral"],
};
const CHANNEL: Record<string, string> = { AGENT: "LegalOS", MCP: "IA externa (MCP)", API: "API", ASSISTANT: "Assistente" };
const ACTIVE = new Set(["PLANNING", "OPEN", "RUNNING", "WAITING_APPROVAL"]);

export function AgentGoalForm({ available, reason, off, canEnable }: { available: boolean; reason: string | null; off?: boolean; canEnable?: boolean }) {
  const { run, pending, error } = useRun();
  const [goal, setGoal] = React.useState("");
  if (!available) {
    return (
      <div className="space-y-2">
        <Alert tone="info">{off ? `O assistente está desligado.${canEnable ? "" : " Peça ao administrador para ligar."}` : reason ?? AI_UNAVAILABLE}</Alert>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {off && canEnable ? <Button size="sm" loading={pending} onClick={() => run(() => setFeatureAction({ feature: "assistant", on: true }))}>Ligar assistente</Button> : null}
      </div>
    );
  }
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => startAgentRunAction(goal), undefined, () => setGoal("")); }}>
      <Textarea aria-label="Pedido ao agente" rows={3} maxLength={500} value={goal} onChange={(e) => setGoal(e.target.value)}
        placeholder="Ex.: Ache a cliente Maria Souza, crie uma tarefa para revisar a procuração dela até sexta e comente na tarefa o que falta." />
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" loading={pending} disabled={goal.trim().length < 5}>Planejar e executar</Button>
        <span className="text-xs text-muted">Leituras rodam na hora. Toda escrita vira proposta e espera a sua aprovação.</span>
      </div>
    </form>
  );
}

function RunCard({ r }: { r: RunItem }) {
  const { run, pending, error } = useRun();
  const [label, tone] = RUN_STATE[r.state] ?? [r.state, "neutral"];
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{r.goal ?? "Sem objetivo"} <Badge tone={tone}>{label}</Badge></p>
          <p className="text-xs text-muted">{r.createdAt} · via {CHANNEL[r.channel] ?? r.channel} · trace {r.id.slice(0, 8)}</p>
          {r.summary ? <p className="mt-1 text-xs text-muted">{r.summary}</p> : null}
        </div>
        {ACTIVE.has(r.state) ? (
          <div className="flex gap-2">
            {r.state === "WAITING_APPROVAL" ? <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => refreshAgentRunAction(r.id))}>Atualizar</Button> : null}
            <Button size="sm" variant="danger" loading={pending} onClick={() => run(() => cancelAgentRunAction(r.id))}>Cancelar</Button>
          </div>
        ) : null}
      </div>
      {r.steps.length ? (
        <ol className="space-y-1 text-xs">
          {r.steps.map((s) => {
            const [sl, st] = STEP_STATE[s.status] ?? [s.status, "neutral"];
            return (
              <li key={s.id} className="flex flex-wrap items-baseline gap-2">
                <span className="w-6 font-mono text-muted">{s.id}</span>
                <span className="min-w-0 flex-1">{s.label ?? s.tool} <span className="text-muted">· {s.setor} · {s.policy === "auto" ? "leitura" : "escrita com aprovação"}</span></span>
                <Badge tone={st}>{sl}</Badge>
                {s.error ? <span role="alert" className="basis-full pl-8 text-danger">{s.error.message}</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
    </li>
  );
}

export function AgentRunList({ items }: { items: RunItem[] }) {
  if (items.length === 0) return <p className="p-6 text-center text-sm text-muted">Nenhuma execução ainda.</p>;
  return <ul className="divide-y divide-border px-4">{items.map((r) => <RunCard key={r.id + r.state} r={r} />)}</ul>;
}
