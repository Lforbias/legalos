"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { BadgeCheck, CheckCheck, RotateCcw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field, Input } from "@/components/ui/form";
import { cancelDeadlineAction, fulfillDeadlineAction, reopenDeadlineAction, validateDeadlineAction } from "./actions";

export function DeadlineControls({ id, status, canWrite, canValidate }: { id: string; status: string; canWrite: boolean; canValidate: boolean }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => ReturnType<typeof validateDeadlineAction>) => {
    setError(null);
    start(async () => {
      const res = await fn();
      if (!res.ok) setError(res.message ?? "Não foi possível concluir a operação.");
      router.refresh();
    });
  };
  const [reopening, setReopening] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const open = status === "DRAFT" || status === "VALIDATED";
  return (
    <div className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {status === "DRAFT" ? (
        canValidate ? (
          <Button loading={pending} onClick={() => run(() => validateDeadlineAction(id))}>
            <BadgeCheck className="h-4 w-4" aria-hidden /> Validar prazo
          </Button>
        ) : (
          <p className="text-xs text-muted">Aguardando validação de um profissional com a permissão “Validar prazos”.</p>
        )
      ) : null}
      {status === "VALIDATED" && canWrite ? (
        <Button variant="secondary" loading={pending} onClick={() => run(() => fulfillDeadlineAction(id))}>
          <CheckCheck className="h-4 w-4" aria-hidden /> Marcar como cumprido
        </Button>
      ) : null}
      {!open && canWrite ? (
        reopening ? (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => reopenDeadlineAction(id, reason)); }}>
            <Field label="Motivo da reabertura" htmlFor="reopen-reason"><Input id="reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500} /></Field>
            <div className="flex gap-2">
              <Button type="submit" size="sm" loading={pending}>Reabrir</Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setReopening(false)}>Voltar</Button>
            </div>
          </form>
        ) : (
          <Button variant="secondary" onClick={() => setReopening(true)}><RotateCcw className="h-4 w-4" aria-hidden /> Reabrir prazo</Button>
        )
      ) : null}
      {open && canWrite ? (
        <ConfirmAction label="Cancelar prazo" confirmLabel="Sim, cancelar" description="Use quando o prazo foi cadastrado por engano ou deixou de existir. Fica registrado na auditoria." action={() => cancelDeadlineAction(id)} onDone={() => router.refresh()} />
      ) : null}
    </div>
  );
}
