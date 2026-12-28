"use client";

import { flash } from "@/components/ui/flash";
import { FormErrorSummary } from "@/components/forms/error-summary";
import { confirmLeave } from "@/components/forms/leave-guard";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Calculator } from "lucide-react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { calculateDeadlineAction, createDeadlineAction, updateDeadlineAction } from "./actions";
import { countKey, isDueDateStale, isPastDueDate } from "./form-checks";
import { COUNT_TYPES, COUNT_TYPE_LABEL, DEADLINE_KINDS, deadlineSchema, type DeadlineInput } from "./schemas";


export function DeadlineForm({
  deadlineId,
  initial,
  members,
  cases,
  lockCase,
  clientName,
  noticeId,
  onClose,
}: {
  /** Em janela suspensa: salvar e cancelar fecham a janela, sem sair da página. */
  onClose?: (saved: boolean) => void;
  deadlineId?: string;
  initial: DeadlineInput;
  members: { id: string; name: string }[];
  cases: { id: string; title: string; number: string | null }[];
  lockCase?: boolean;
  /** Na edição: cliente do processo, só para conferência. */
  clientName?: string;
  noticeId?: string;
}) {
  const router = useRouter();
  const [calcMsg, setCalcMsg] = React.useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [calculating, startCalc] = React.useTransition();
  const [notice, setNotice] = React.useState<string | null>(null);
  const { form, submit, pending, message } = useServerForm<DeadlineInput, { id: string }>({
    schema: deadlineSchema,
    defaultValues: initial,
    action: async (v) => {
      if (deadlineId) {
        const res = await updateDeadlineAction(deadlineId, v);
        if (res.ok && res.data?.revalidate) setNotice("A data foi alterada: a validação anterior foi desfeita e o prazo precisa ser validado novamente.");
        return res.ok ? { ok: true, data: { id: deadlineId } } : { ok: false, message: res.message, fieldErrors: res.fieldErrors };
      }
      return createDeadlineAction(v, noticeId);
    },
    onSuccess: (data) => {
      flash("Prazo salvo.");
      if (onClose) return onClose(true);
      router.replace(`/prazos/${data?.id ?? deadlineId}`);
      router.refresh();
    },
  });
  const err = (n: keyof DeadlineInput) => fieldError(form, n);

  const calculate = () => {
    setCalcMsg(null);
    const [startDate, days, countType] = form.getValues(["startDate", "days", "countType"]);
    startCalc(async () => {
      const res = await calculateDeadlineAction({ startDate, days, countType }).catch(() => ({ ok: false as const, message: "Não deu para calcular agora. Tente de novo.", data: undefined }));
      if (!res.ok || !res.data) {
        setCalcMsg({ tone: "error", text: res.message ?? "Não foi possível calcular. Confira a data de início, os dias e o tipo de contagem." });
        return;
      }
      form.setValue("dueDate", res.data.dueDate, { shouldDirty: true, shouldValidate: true });
      form.setValue("calculationNote", res.data.note, { shouldDirty: true });
      setBaseline(countKey({ startDate, days, countType }));
      setCalcMsg({ tone: "info", text: `Sugestão: ${formatYmd(res.data.dueDate)}. Confira o resultado antes de salvar — o cálculo é apenas um auxílio.` });
    });
  };

  const [startDate, days, countType, dueDate] = form.watch(["startDate", "days", "countType", "dueDate"]);
  const currentKey = countKey({ startDate, days, countType });
  const [baseline, setBaseline] = React.useState<string | null>(initial.dueDate && initial.startDate && initial.days ? countKey(initial) : null);
  const stale = isDueDateStale(baseline, currentKey, dueDate);
  // data fatal no passado: avisa e pede confirmação (na edição, só se a data mudou)
  const past = isPastDueDate(dueDate, todayYmd(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const needsConfirm = past && !(deadlineId && dueDate === initial.dueDate);
  const [confirmedPast, setConfirmedPast] = React.useState("");
  const [askPast, setAskPast] = React.useState(false);
  const confirmRef = React.useRef<HTMLInputElement>(null);
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    if (needsConfirm && confirmedPast !== dueDate) {
      e.preventDefault();
      setAskPast(true);
      confirmRef.current?.focus();
      confirmRef.current?.scrollIntoView({ block: "center" });
      return;
    }
    void submit(e);
  };

  // o cliente só filtra a lista de processos; o prazo continua ligado ao processo
  const [client, setClient] = React.useState({ id: "", name: "" });
  const initialCase = cases.find((c) => c.id === initial.caseId);
  const [caseLabel, setCaseLabel] = React.useState(initialCase ? `${initialCase.title}${initialCase.number ? ` (${initialCase.number})` : ""}` : initial.caseId ? "Processo vinculado" : "");

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {notice ? <Alert tone="warning">{notice}</Alert> : null}
      <Alert tone="warning">
        O prazo fica <strong>aguardando conferência</strong>.
        <details className="inline-block align-top open:block">
          <summary className="ml-1 cursor-pointer underline">Saiba mais</summary>
          <p className="mt-1">
            Um profissional habilitado precisa conferir e validar. A calculadora é uma sugestão (considera fins de semana, feriados nacionais, recesso forense e Sexta-feira Santa) e <strong>não substitui a conferência humana</strong> — feriados locais e suspensões de prazo não são considerados.
          </p>
        </details>
      </Alert>

      <Card>
        <CardHeader title="Identificação" />
        <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {deadlineId ? (
            <dl className="grid gap-3 text-sm md:col-span-2 md:grid-cols-2">
              <div><dt className="text-xs text-muted">Cliente</dt><dd>{clientName || "—"}</dd></div>
              <div><dt className="text-xs text-muted">Processo</dt><dd>{caseLabel}</dd></div>
              <dd className="text-xs text-muted md:col-span-2">Processo e cliente não mudam num prazo já cadastrado.</dd>
            </dl>
          ) : null}
          {lockCase || deadlineId ? null : (
            <Field label="Cliente" htmlFor="clientId" hint="Opcional. Escolha para ver só os processos dele.">
              <ClientPicker
                id="clientId"
                value={client.id}
                label={client.name}
                onChange={(id, name) => {
                  setClient({ id, name });
                  form.setValue("caseId", "", { shouldDirty: true });
                  setCaseLabel("");
                }}
              />
            </Field>
          )}
          {deadlineId ? null : <div className={lockCase ? "md:col-span-2" : undefined}>
            <Field label="Processo" htmlFor="caseId" required error={err("caseId")}>
              <CasePicker
                key={client.id}
                clientId={client.id || null}
                id="caseId"
                value={form.watch("caseId") ?? ""}
                label={caseLabel}
                disabled={lockCase}
                invalid={Boolean(err("caseId"))}
                onChange={(id, label, picked) => {
                  form.setValue("caseId", id, { shouldDirty: true });
                  setCaseLabel(label);
                  if (picked) setClient(picked);
                }}
              />
            </Field>
          </div>}
          <Field label="Título" htmlFor="title" required error={err("title")}>
            <Input id="title" aria-invalid={Boolean(err("title"))} {...form.register("title")} />
          </Field>
          <Field label="Tipo" htmlFor="kind" error={err("kind")}>
            <Input id="kind" list="deadline-kinds" {...form.register("kind")} />
            <datalist id="deadline-kinds">
              {DEADLINE_KINDS.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
          </Field>
          <Field label="Responsável" htmlFor="responsibleId" error={err("responsibleId")}>
            <Select id="responsibleId" {...form.register("responsibleId")}>
              <option value="">Sem responsável</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </Select>
          </Field>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Contagem" description="Opcional: preencha para calcular a data sugerida. Você pode informar a data fatal diretamente." />
        <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <Field label="Ciência / publicação" htmlFor="startDate" error={err("startDate")} hint="O início da contagem é o primeiro dia útil seguinte.">
            <Input id="startDate" type="date" {...form.register("startDate")} />
          </Field>
          <Field label="Dias" htmlFor="days" error={err("days")}>
            <Input id="days" inputMode="numeric" {...form.register("days")} />
          </Field>
          <Field label="Contagem" htmlFor="countType" error={err("countType")}>
            <Select id="countType" {...form.register("countType")}>
              <option value="">—</option>
              {COUNT_TYPES.map((c) => (
                <option key={c} value={c}>{COUNT_TYPE_LABEL[c]}</option>
              ))}
            </Select>
          </Field>
          <div className="flex items-end">
            <Button variant="secondary" onClick={calculate} loading={calculating}>
              <Calculator className="h-4 w-4" aria-hidden /> Calcular sugestão
            </Button>
          </div>
          {calcMsg ? (
            <div className="md:col-span-4">
              <Alert tone={calcMsg.tone === "error" ? "error" : "info"}>{calcMsg.text}</Alert>
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Datas" />
        <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Data fatal" htmlFor="dueDate" required error={err("dueDate")}>
            <Input id="dueDate" type="date" aria-invalid={Boolean(err("dueDate"))} {...form.register("dueDate", { onChange: () => setBaseline((b) => (b === null ? null : currentKey)) })} />
          </Field>
          <Field label="Prazo interno" htmlFor="internalDueDate" error={err("internalDueDate")} hint="Meta de entrega anterior à data fatal.">
            <Input id="internalDueDate" type="date" aria-invalid={Boolean(err("internalDueDate"))} {...form.register("internalDueDate")} />
          </Field>
          {stale ? (
            <div className="md:col-span-2">
              <Alert tone="warning"><strong>Data fatal desatualizada:</strong> a ciência, os dias ou a contagem mudaram. Clique em “Calcular sugestão” ou corrija a data.</Alert>
            </div>
          ) : null}
          {past ? (
            <div className="md:col-span-2">
              <Alert tone="warning">
                <strong>A data fatal {formatYmd(dueDate)} já passou.</strong> Confira o dia, o mês e o ano.
                {needsConfirm ? (
                  <label className="mt-1 flex items-center gap-2">
                    <input ref={confirmRef} type="checkbox" className="h-4 w-4" checked={confirmedPast === dueDate} onChange={(e) => setConfirmedPast(e.target.checked ? dueDate : "")} />
                    Confirmo que a data fatal é anterior a hoje
                  </label>
                ) : null}
              </Alert>
            </div>
          ) : null}
          <details className="md:col-span-2" open={Boolean(err("calculationNote"))}>
            <summary className="cursor-pointer text-sm font-medium">Memória do cálculo</summary>
            <div className="mt-2">
              <Field label="Memória do cálculo" htmlFor="calculationNote" error={err("calculationNote")}>
                <Textarea id="calculationNote" rows={4} {...form.register("calculationNote")} />
              </Field>
            </div>
          </details>
          <div className="md:col-span-2">
            <Field label="Observações" htmlFor="notes" error={err("notes")}>
              <Textarea id="notes" rows={3} {...form.register("notes")} />
            </Field>
          </div>
        </CardBody>
      </Card>

      {message ? <Alert tone="error">{message}</Alert> : null}
      {askPast && needsConfirm && confirmedPast !== dueDate ? <Alert tone="error">Para salvar, confirme que a data fatal é anterior a hoje.</Alert> : null}
      <FormErrorSummary errors={form.formState.errors} labels={{ caseId: "Processo", title: "Título", startDate: "Ciência / publicação", days: "Dias", countType: "Contagem", dueDate: "Data fatal", internalDueDate: "Prazo interno" }} />
      <div className="sticky bottom-0 z-10 flex gap-2 border-t border-border bg-bg py-3">
        <Button type="submit" loading={pending}>{deadlineId ? "Salvar alterações" : "Salvar prazo"}</Button>
        <Button variant="ghost" onClick={() => confirmLeave(() => (onClose ? onClose(false) : router.back()))} disabled={pending}>Cancelar</Button>
      </div>
    </form>
  );
}
