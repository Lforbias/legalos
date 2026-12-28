"use client";

import { ClientPicker } from "@/modules/clients/client-picker";
import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { ActionButton } from "@/components/ui/action-button";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { addLeadActivityAction, changeLeadStageAction, convertLeadAction, deleteLeadAction, markLeadLostAction, openPreCaseForLeadAction, reopenLeadAction } from "./actions";
import { CASE_AREAS, preCaseSchema, type PreCaseInput } from "@/modules/cases/schemas";
import { ACTIVITY_KINDS, ACTIVITY_LABEL, activitySchema, convertSchema, LEAD_STAGE_LABEL, lostSchema, OPEN_STAGES, type ActivityInput, type ConvertInput, type LostInput } from "./schemas";

export function StageSelect({ leadId, stage, compact }: { leadId: string; stage: string; compact?: boolean }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div>
      <label className="sr-only" htmlFor={`stage-${leadId}`}>Etapa da oportunidade</label>
      <Select
        id={`stage-${leadId}`}
        value={stage}
        disabled={pending}
        className={compact ? "h-8 text-xs" : undefined}
        onChange={(e) => {
          const next = e.target.value;
          setError(null);
          start(async () => {
            const res = await safeAction(() => changeLeadStageAction(leadId, next));
            // o seletor volta sozinho para a etapa gravada
            if (!res.ok) setError(res.offline ? "Não salvou. Verifique a internet e tente de novo." : (res.message ?? "Não foi possível mover a oportunidade."));
            if (!res.offline) router.refresh();
          });
        }}
      >
        {OPEN_STAGES.map((s) => (
          <option key={s} value={s}>{LEAD_STAGE_LABEL[s]}</option>
        ))}
      </Select>
      {error ? <p role="alert" className="mt-1 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

export function ActivityForm({ leadId }: { leadId: string }) {
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<ActivityInput, undefined>({
    schema: activitySchema,
    defaultValues: { kind: "NOTE", body: "" },
    action: (v) => addLeadActivityAction(leadId, v),
    onSuccess: (_d, f) => {
      f.reset({ kind: "NOTE", body: "" });
      router.refresh();
    },
  });
  const err = fieldError(form, "body");
  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <div className="flex gap-2">
        <label className="sr-only" htmlFor="act-kind">Tipo de contato</label>
        <Select id="act-kind" className="w-40" {...form.register("kind")}>
          {ACTIVITY_KINDS.map((k) => (
            <option key={k} value={k}>{ACTIVITY_LABEL[k]}</option>
          ))}
        </Select>
      </div>
      <label className="sr-only" htmlFor="act-body">Registro do contato</label>
      <Textarea id="act-body" rows={3} placeholder="O que foi conversado ou combinado?" aria-invalid={Boolean(err)} {...form.register("body")} />
      {err ? <p role="alert" className="text-xs text-danger">{err}</p> : null}
      <Button type="submit" size="sm" loading={pending}>Registrar contato</Button>
    </form>
  );
}

export function LostForm({ leadId }: { leadId: string }) {
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<LostInput, undefined>({
    schema: lostSchema,
    defaultValues: { reason: "" },
    action: (v) => markLeadLostAction(leadId, v),
    onSuccess: () => router.refresh(),
  });
  const err = fieldError(form, "reason");
  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Marcar como perdido" htmlFor="lost-reason" required error={err}>
        <Input id="lost-reason" placeholder="Motivo da perda" aria-invalid={Boolean(err)} {...form.register("reason")} />
      </Field>
      <Button type="submit" size="sm" variant="secondary" loading={pending}>Marcar como perdido</Button>
    </form>
  );
}

function AreaSelect({ id, value, onChange, disabled }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <Select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">Sem área definida</option>
      {CASE_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}
    </Select>
  );
}

export function ConvertForm({ leadId, type, canReadClients = false, canWriteCases = false, defaultCaseTitle = "", lawyers = [] }: { leadId: string; type: "PERSON" | "COMPANY"; canReadClients?: boolean; canWriteCases?: boolean; defaultCaseTitle?: string; lawyers?: { id: string; name: string }[] }) {
  const [existing, setExisting] = React.useState(false);
  const [clientLabel, setClientLabel] = React.useState("");
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<ConvertInput, { clientId: string; caseId: string | null }>({
    schema: convertSchema,
    defaultValues: { document: "", existingClientId: "", openCase: false, caseTitle: defaultCaseTitle, caseArea: "", lawyerId: "", told: "", promised: "" },
    action: (v) => convertLeadAction(leadId, v),
    onSuccess: (d) => {
      if (d?.caseId) router.push(`/processos/${d.caseId}`);
      else if (d) router.push(`/clientes/${d.clientId}`);
      router.refresh();
    },
  });
  const err = fieldError(form, "document");
  const openCase = Boolean(form.watch("openCase"));
  const titleErr = fieldError(form, "caseTitle");
  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {message ? <Alert tone="error">{message}</Alert> : null}
      {canReadClients && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={existing} disabled={pending} onChange={e => { setExisting(e.target.checked); form.setValue("document", ""); form.setValue("existingClientId", ""); }} />Vincular a cliente já cadastrado</label>}
      {existing ? <Field label="Cliente existente" htmlFor="conversion-client"><ClientPicker id="conversion-client" value={form.watch("existingClientId") ?? ""} label={clientLabel} disabled={pending} onChange={(id, label) => { form.setValue("existingClientId", id); setClientLabel(label); }} /></Field> : <Field label={`Converter em cliente — ${type === "PERSON" ? "CPF" : "CNPJ"} (opcional)`} htmlFor="conv-doc" error={err} hint="Cria o cliente ativo com os dados da oportunidade e marca a oportunidade como ganha.">
        <Input id="conv-doc" aria-invalid={Boolean(err)} {...form.register("document")} />
      </Field>}
      {canWriteCases ? (
        <div className="space-y-2 rounded-md border border-border p-3">
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" disabled={pending} {...form.register("openCase")} />Abrir caso pré-processual</label>
          {openCase ? (
            <>
              <Field label="Título do caso" htmlFor="conv-case-title" required error={titleErr}>
                <Input id="conv-case-title" aria-invalid={Boolean(titleErr)} {...form.register("caseTitle")} />
              </Field>
              <Field label="Área jurídica" htmlFor="conv-case-area">
                <AreaSelect id="conv-case-area" value={form.watch("caseArea") ?? ""} disabled={pending} onChange={(v) => form.setValue("caseArea", v)} />
              </Field>
              <p className="text-xs text-muted">O caso começa em “Análise inicial”, já com o cliente como parte e ligado a esta oportunidade.</p>
              {lawyers.length ? (
                <>
                  <Field label="Passar para um advogado (opcional)" htmlFor="conv-lawyer" hint="Ele precisa aceitar. Até lá, o caso continua com você.">
                    <Select id="conv-lawyer" disabled={pending} {...form.register("lawyerId")}>
                      <option value="">Ficar comigo</option>
                      {lawyers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </Select>
                  </Field>
                  {form.watch("lawyerId") ? (
                    <>
                      <Field label="O que o cliente contou" htmlFor="conv-told" required error={fieldError(form, "told")}>
                        <Textarea id="conv-told" rows={3} {...form.register("told")} />
                      </Field>
                      <Field label="O que foi prometido" htmlFor="conv-promised">
                        <Textarea id="conv-promised" rows={2} {...form.register("promised")} />
                      </Field>
                    </>
                  ) : null}
                </>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      <Button type="submit" size="sm" loading={pending} disabled={existing && !form.watch("existingClientId")}>{openCase ? "Converter e abrir caso" : "Converter em cliente"}</Button>
    </form>
  );
}

/** Para leads já ganhos: abre um caso pré-processual ligado ao cliente e ao lead. */
export function OpenPreCaseForm({ leadId, defaultTitle }: { leadId: string; defaultTitle: string }) {
  const router = useRouter();
  const { form, submit, pending, message } = useServerForm<PreCaseInput, { caseId: string }>({
    schema: preCaseSchema,
    defaultValues: { title: defaultTitle, area: "", subject: "" },
    action: (v) => openPreCaseForLeadAction(leadId, v),
    onSuccess: (d) => {
      if (d) router.push(`/processos/${d.caseId}`);
      router.refresh();
    },
  });
  const titleErr = fieldError(form, "title");
  return (
    <form onSubmit={submit} noValidate className="space-y-2">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Field label="Título do caso" htmlFor="pre-case-title" required error={titleErr}>
        <Input id="pre-case-title" aria-invalid={Boolean(titleErr)} {...form.register("title")} />
      </Field>
      <Field label="Área jurídica" htmlFor="pre-case-area">
        <AreaSelect id="pre-case-area" value={form.watch("area")} disabled={pending} onChange={(v) => form.setValue("area", v)} />
      </Field>
      <Button type="submit" size="sm" loading={pending}>Abrir caso pré-processual</Button>
    </form>
  );
}

export function ReopenButton({ leadId }: { leadId: string }) {
  return <ActionButton label="Reabrir oportunidade" variant="secondary" size="sm" action={() => reopenLeadAction(leadId)} />;
}

export function DeleteLeadButton({ leadId }: { leadId: string }) {
  const router = useRouter();
  return (
    <ConfirmAction
      label="Excluir oportunidade"
      confirmLabel="Excluir oportunidade"
      description="A oportunidade deixa de aparecer no funil."
      action={() => deleteLeadAction(leadId)}
      onDone={() => router.push("/crm")}
    />
  );
}
