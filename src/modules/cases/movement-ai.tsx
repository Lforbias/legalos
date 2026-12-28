"use client";

import { Sparkles } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/kanban/use-run";
import type { MovementInterpretation } from "@/server/services/movement-ai.service";
import { interpretMovementAction } from "./movement-ai-actions";

const ACTION_LABEL = { sim: "Exige ação", nao: "Não exige ação", talvez: "Confira se exige ação" } as const;

export function MovementAi({ eventId, result, canAsk }: { eventId: string; result: MovementInterpretation | null; canAsk: boolean }) {
  const { run, pending, error } = useRun();
  if (!result) {
    if (!canAsk) return null;
    return (
      <div className="mt-2 space-y-1">
        <Button type="button" variant="secondary" size="sm" loading={pending} onClick={() => run(() => interpretMovementAction(eventId))}>
          <Sparkles className="h-3.5 w-3.5" aria-hidden /> Interpretar com IA
        </Button>
        {error ? <Alert tone="error">{error}</Alert> : null}
      </div>
    );
  }
  return (
    <div className={`mt-2 space-y-1 rounded-md border px-2.5 py-2 text-sm ${result.exigeAcao === "nao" ? "border-border bg-surface-2" : "border-warning/40 bg-warning-bg"}`} data-testid="movement-ai">
      <p><span className="font-medium">O que aconteceu:</span> {result.aconteceu}</p>
      <p><span className="font-medium">{ACTION_LABEL[result.exigeAcao]}.</span> {result.acao}</p>
      {result.proximoPasso ? <p><span className="font-medium">Próximo passo:</span> {result.proximoPasso}</p> : null}
      {result.textoCliente ? <p className="whitespace-pre-wrap"><span className="font-medium">Texto sugerido ao cliente:</span> {result.textoCliente}</p> : null}
      <p className="text-xs text-muted">Gerado por IA: confira antes de usar. Nenhum prazo foi criado e nada foi enviado ao cliente.</p>
    </div>
  );
}
