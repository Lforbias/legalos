"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { BadgeCheck, CheckCheck, RotateCcw } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field, Input } from "@/components/ui/form";
import { formatYmd } from "@/lib/dates/ymd";
import { cancelDeadlineAction, fulfillDeadlineAction, reopenDeadlineAction, requestDeadlineValidationAction, validateDeadlineAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

type Validator = { name: string; responsible: boolean };

function ValidationRequest({ id, validators }: { id: string; validators: Validator[] }) {
  const [pending, start] = React.useTransition();
  const [result, setResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const responsible = validators.find((v) => v.responsible);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">{validators.length ? `Aguardando validação. Podem validar: ${validators.map((v) => v.name).join(", ")}.` : "Aguardando validação de um profissional com a permissão “Validar prazos”."}</p>
      {result ? <Alert tone={result.ok ? "success" : "error"}>{result.text}</Alert> : null}
      {validators.length && !result?.ok ? (
        <Button size="sm" variant="secondary" loading={pending} onClick={() => start(async () => {
          const res = await safeAction(() => requestDeadlineValidationAction(id));
          setResult(res.ok ? { ok: true, text: `Aviso enviado a ${res.data?.names.join(", ")}.` } : { ok: false, text: res.message ?? "Não foi possível enviar o aviso." });
        })}>{responsible ? "Avisar responsável" : "Avisar quem pode validar"}</Button>
      ) : null}
    </div>
  );
}

export function DeadlineControls({ id, status, canWrite, canValidate, dueDate, caseTitle, counting, validators = [] }: { id: string; status: string; canWrite: boolean; canValidate: boolean; dueDate: string; caseTitle: string; counting: string | null; validators?: Validator[] }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => ReturnType<typeof validateDeadlineAction>, offlineMessage?: string) => {
    setError(null);
    start(async () => {
      const res = await safeAction(fn, offlineMessage);
      if (!res.ok) setError(res.message ?? "Não foi possível concluir a operação.");
      if (!res.offline) router.refresh();
    });
  };
  const [reopening, setReopening] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [validating, setValidating] = React.useState(false);
  const [checked, setChecked] = React.useState(false);
  const open = status === "DRAFT" || status === "VALIDATED";
  return (
    <div className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {status === "DRAFT" ? (
        canValidate ? (
          validating ? (
            <div role="group" aria-label="Confirmar validação" className="space-y-2 text-sm">
              <dl className="space-y-1">
                <div><dt className="text-xs text-muted">Data fatal</dt><dd className="text-base font-semibold">{formatYmd(dueDate)}</dd></div>
                <div><dt className="text-xs text-muted">Processo</dt><dd>{caseTitle}</dd></div>
                <div><dt className="text-xs text-muted">Contagem</dt><dd>{counting ?? "Não registrada neste prazo — confira a data por fora."}</dd></div>
              </dl>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                Conferi a data e a contagem
              </label>
              <p className="text-xs text-muted">A validação não pode ser desfeita.</p>
              <div className="flex gap-2">
                <Button size="sm" loading={pending} disabled={!checked} onClick={() => run(() => validateDeadlineAction(id), "Não foi possível confirmar a validação: a conexão falhou. Considere que o prazo NÃO foi validado, verifique a internet e clique de novo.")}>Confirmar validação</Button>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => { setValidating(false); setChecked(false); }}>Voltar</Button>
              </div>
            </div>
          ) : (
            <Button className="max-sm:w-full" onClick={() => setValidating(true)}>
              <BadgeCheck className="h-4 w-4" aria-hidden /> Validar prazo
            </Button>
          )
        ) : (
          <ValidationRequest id={id} validators={validators} />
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
        // longe do "Validar", para o toque não cair no botão errado
        <div className="border-t border-border pt-4">
          <ConfirmAction trigger={{ variant: "ghost" }} label="Cancelar prazo" confirmLabel="Sim, cancelar o prazo" description="Use quando o prazo foi cadastrado por engano ou deixou de existir. Fica registrado na auditoria." action={() => cancelDeadlineAction(id)} onDone={() => router.refresh()} />
        </div>
      ) : null}
    </div>
  );
}
