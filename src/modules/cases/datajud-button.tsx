"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { grauLabel } from "@/lib/datajud/labels";
import type { DatajudCaseState } from "@/server/services/datajud.service";
import { datajudStateAction, syncDatajudAction } from "./datajud-actions";

/**
 * Situação do DataJud no processo. A consulta é automática; o botão só passa este processo na frente.
 * Nada aqui espera o CNJ: enfileira e acompanha, e a pessoa pode sair da tela.
 */
export function DatajudStatusPanel({ caseId, initial, canSync, timeZone }: { caseId: string; initial: DatajudCaseState; canSync: boolean; timeZone: string }) {
  const router = useRouter();
  const [state, setState] = React.useState(initial);
  const [seen, setSeen] = React.useState(initial);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  if (seen !== initial) {
    setSeen(initial);
    setState(initial);
  }
  const working = state.queued || state.running;

  React.useEffect(() => {
    if (!working) return;
    let tries = 0;
    const timer = setInterval(async () => {
      // uma consulta dura no máximo 5 minutos; depois disso a rotina assume e não vale seguir perguntando
      if (++tries > 90) return clearInterval(timer);
      const r = await datajudStateAction(caseId);
      if (!r.ok || !r.data) return;
      setState(r.data);
      if (!r.data.queued && !r.data.running) {
        clearInterval(timer);
        router.refresh();
      }
    }, 4_000);
    return () => clearInterval(timer);
  }, [working, caseId, router]);

  const when = (d: Date) => new Date(d).toLocaleString("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" });
  return (
    <>
      {canSync ? (
        <Button
          variant="secondary"
          loading={pending}
          disabled={working}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await syncDatajudAction(caseId);
              if (!r.ok) return setError(r.message ?? "Não foi possível consultar o DataJud.");
              setState((s) => ({ ...s, queued: true, error: null }));
            })
          }
        >
          Consultar DataJud
        </Button>
      ) : null}
      <div className="order-last basis-full space-y-2" data-testid="datajud-status">
        <p className="text-xs text-muted" role="status">
          {working
            ? "DataJud: consultando em segundo plano. O CNJ pode levar alguns minutos; você pode sair desta tela."
            : `DataJud (automático): ${state.syncedAt ? `atualizado em ${when(state.syncedAt)}` : "ainda sem consulta concluída"}.`}
        </p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {!working && state.error ? (
          <Alert tone="error">
            A última consulta ao DataJud falhou{state.attemptedAt ? ` (${when(state.attemptedAt)})` : ""}: {state.error}
            {state.nextAt ? ` O sistema tenta de novo sozinho a partir de ${when(state.nextAt)}.` : ""}
          </Alert>
        ) : null}
        {!working && state.warning ? <Alert tone="info">{state.warning}</Alert> : null}
        {state.instances.length > 1 ? (
          <ul className="text-xs text-muted">
            {state.instances.map((i, n) => (
              <li key={n}>{[grauLabel(i.grau), i.classe, i.orgaoJulgador, `${i.movements} andamento(s)`].filter(Boolean).join(" · ")}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </>
  );
}
