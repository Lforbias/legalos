"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { changePreStageAction, promoteToJudicialAction } from "./actions";
import { PRE_STAGE_HINT, PRE_STAGE_LABEL, PRE_STAGES, promoteSchema, type PreStage, type PromoteInput } from "./schemas";
import { safeAction } from "@/lib/safe-action";

/** Etapa do caso pré-processual, com a explicação de cada uma. */
export function PreStageControl({ caseId, stage, canWrite }: { caseId: string; stage: PreStage; canWrite: boolean }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const current = PRE_STAGES.indexOf(stage);
  return (
    <div className="space-y-3">
      <ol className="space-y-1" aria-label="Etapas do pré-processual">
        {PRE_STAGES.map((s, i) => (
          <li key={s} className={`flex items-start gap-2 text-xs ${i === current ? "font-semibold text-fg" : i < current ? "text-muted line-through decoration-border" : "text-muted"}`}>
            <span aria-hidden className={`mt-1 h-2 w-2 shrink-0 rounded-full ${i === current ? "bg-primary" : i < current ? "bg-success" : "bg-border"}`} />
            <span>{PRE_STAGE_LABEL[s]}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted">{PRE_STAGE_HINT[stage]}</p>
      {canWrite ? (
        <div>
          <label htmlFor={`pre-stage-${caseId}`} className="mb-1 block text-xs font-medium">Mudar etapa</label>
          <Select
            id={`pre-stage-${caseId}`}
            value={stage}
            disabled={pending}
            className="h-8 text-xs"
            onChange={(e) => {
              setError(null);
              const next = e.target.value;
              start(async () => {
                const res = await safeAction(() => changePreStageAction(caseId, next));
                if (!res.ok) setError(res.message ?? "Não foi possível alterar a etapa.");
                if (!res.offline) router.refresh();
              });
            }}
          >
            {PRE_STAGES.map((s) => <option key={s} value={s}>{PRE_STAGE_LABEL[s]}</option>)}
          </Select>
          {error ? <p role="alert" className="mt-1 text-xs text-danger">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Converte o caso pré-processual em processo judicial quando a ação é distribuída. */
export function PromoteToJudicialForm({ caseId, defaults }: { caseId: string; defaults: { court: string; courtUnit: string; courtState: string } }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const { form, submit, pending, message } = useServerForm<PromoteInput, undefined>({
    schema: promoteSchema,
    defaultValues: { number: "", court: defaults.court, courtUnit: defaults.courtUnit, courtState: defaults.courtState, distributedAt: "" },
    action: (v) => promoteToJudicialAction(caseId, v),
    onSuccess: () => {
      setOpen(false);
      router.refresh();
    },
  });
  if (!open) return <Button type="button" size="sm" onClick={() => setOpen(true)}>Virou ação: converter em processo judicial</Button>;
  const e = (k: keyof PromoteInput) => fieldError(form, k);
  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Número CNJ" htmlFor="promote-number" required error={e("number")}>
        <Input id="promote-number" placeholder="NNNNNNN-DD.AAAA.J.TR.OOOO" aria-invalid={Boolean(e("number"))} {...form.register("number")} />
      </Field>
      <Field label="Tribunal / órgão" htmlFor="promote-court" error={e("court")}>
        <Input id="promote-court" {...form.register("court")} />
      </Field>
      <Field label="Vara / unidade" htmlFor="promote-unit" error={e("courtUnit")}>
        <Input id="promote-unit" {...form.register("courtUnit")} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="UF" htmlFor="promote-uf" error={e("courtState")}>
          <Input id="promote-uf" maxLength={2} {...form.register("courtState")} />
        </Field>
        <Field label="Distribuição" htmlFor="promote-date" error={e("distributedAt")}>
          <Input id="promote-date" type="date" {...form.register("distributedAt")} />
        </Field>
      </div>
      <p className="text-xs text-muted">Linha do tempo, documentos, tarefas, partes e o vínculo com o CRM continuam no mesmo cadastro.</p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending}>Converter em processo</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>Cancelar</Button>
      </div>
    </form>
  );
}
