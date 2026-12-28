"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { grauLabel } from "@/lib/datajud/labels";
import type { DatajudCaseState } from "@/server/services/datajud.service";
import { datajudStateAction, syncDatajudAction } from "./datajud-actions";
import { safeAction } from "@/lib/safe-action";
import { plural } from "@/lib/format/plural";
import { TjspEprocSyncStatus, useTjspEprocSync } from "./tjsp-eproc-sync-button";

/**
 * "Atualizar do tribunal": um botão só para o DataJud (`initial`) e o TJSP/eproc (`eproc`), com a data da última vez.
 * A consulta do DataJud é automática; o botão só passa este processo na frente.
 * Nada aqui espera o CNJ: enfileira e acompanha, e a pessoa pode sair da tela.
 */
export function CourtUpdatePanel({ caseId, initial, eproc, canSync, timeZone }: { caseId: string; initial: DatajudCaseState | null; eproc: boolean; canSync: boolean; timeZone: string }) {
  const router = useRouter();
  const [state, setState] = React.useState(initial);
  const [seen, setSeen] = React.useState(initial);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const tjsp = useTjspEprocSync(caseId, eproc);
  if (seen !== initial) {
    setSeen(initial);
    setState(initial);
  }
  const working = Boolean(state?.queued || state?.running);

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

  // o registro mais recente entre os graus; consultar hoje não significa que a base do CNJ esteja em dia
  const baseAt = state?.instances.map((i) => i.updatedAt).filter((d): d is string => Boolean(d)).sort().at(-1);
  const when = (d: Date) => new Date(d).toLocaleString("pt-BR", { timeZone, dateStyle: "short", timeStyle: "short" });
  return (
    <>
      {canSync && (state || eproc) ? (
        <Button
          variant="secondary"
          loading={pending || tjsp.loading}
          disabled={working || tjsp.busy}
          onClick={() => {
            if (eproc) void tjsp.startSync();
            if (!state) return;
            start(async () => {
              setError(null);
              const r = await safeAction(() => syncDatajudAction(caseId));
              if (!r.ok) return setError(r.message ?? "Não foi possível consultar o DataJud.");
              setState((s) => (s ? { ...s, queued: true, error: null } : s));
            });
          }}
        >
          <RefreshCw className="h-4 w-4" aria-hidden />
          {tjsp.running ? "Consultando o eproc…" : "Atualizar do tribunal"}
        </Button>
      ) : null}
      <div className="order-last basis-full space-y-2 empty:hidden" data-testid="datajud-status">
        {state ? (
          <>
            <p className="text-xs text-muted" role="status">
              {working
                ? "DataJud: consultando em segundo plano. O CNJ pode levar alguns minutos; você pode sair desta tela."
                : `DataJud (automático): ${state.syncedAt ? `consultado em ${when(state.syncedAt)}` : "ainda sem consulta concluída"}.${
                    !state.syncedAt || !state.instances.length ? "" : baseAt ? ` Base do CNJ atualizada até ${new Date(baseAt).toLocaleDateString("pt-BR", { timeZone })}.` : " O CNJ não informou até quando a base está atualizada."
                  }`}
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
                  <li key={n}>{[grauLabel(i.grau), i.classe, i.orgaoJulgador, `${i.movements} ${plural(i.movements, "andamento", "andamentos")}`].filter(Boolean).join(" · ")}</li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        {eproc ? <TjspEprocSyncStatus job={tjsp.job} error={tjsp.error} timeZone={timeZone} /> : null}
      </div>
    </>
  );
}
