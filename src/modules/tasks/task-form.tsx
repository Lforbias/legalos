"use client";

import { flash } from "@/components/ui/flash";
import { confirmLeave } from "@/components/forms/leave-guard";
import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { addDays, todayYmd, weekday } from "@/lib/dates/ymd";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { createTaskAction, updateTaskAction } from "./actions";
import { ChecklistBuilder, checklistFromDraft, CollaboratorPicker, EMPTY_CHECKLIST } from "./create-extras";
import { setTaskClassificationAction } from "./extras-actions";
import { LabelPicker, type PickerLabel } from "./label-picker";
import { TASK_PRIORITIES, TASK_PRIORITY_LABEL, TASK_STATUSES, TASK_STATUS_LABEL, taskSchema, type TaskInput } from "./schemas";


export function TaskForm({
  taskId,
  initial,
  members,
  cases,
  initialClientLabel = "",
  noticeId,
  noticeFromFunc = false,
  labels,
  initialLabelIds = [],
  typeId = "",
  onClose,
}: {
  /** Em janela suspensa: salvar e cancelar fecham a janela, sem sair da página. */
  onClose?: (saved: boolean) => void;
  taskId?: string;
  initial: TaskInput;
  members: { id: string; name: string }[];
  cases: { id: string; title: string; number: string | null }[];
  initialClientLabel?: string;
  noticeId?: string;
  noticeFromFunc?: boolean;
  labels?: PickerLabel[];
  /** Na edição: o que a tarefa já tem (o tipo é repassado para não ser apagado). */
  initialLabelIds?: string[];
  typeId?: string;
}) {
  const router = useRouter();
  const [labelIds, setLabelIds] = React.useState<string[]>(initialLabelIds);
  const [collaboratorIds, setCollaboratorIds] = React.useState<string[]>([]);
  const [checklist, setChecklist] = React.useState(EMPTY_CHECKLIST);
  const [clientLabel, setClientLabel] = React.useState(initialClientLabel);
  const { form, submit, pending, message } = useServerForm<TaskInput, { id: string }>({
    schema: taskSchema,
    defaultValues: initial,
    action: async (v) => {
      if (taskId) {
        const res = await updateTaskAction(taskId, v);
        const changed = labels && [...labelIds].sort().join() !== [...initialLabelIds].sort().join();
        if (res.ok && changed) {
          const tagged = await setTaskClassificationAction(taskId, { typeId, labelIds });
          if (!tagged.ok) return { ok: false, message: tagged.message };
        }
        return res.ok ? { ok: true, data: { id: taskId } } : { ok: false, message: res.message, fieldErrors: res.fieldErrors };
      }
      const created = await createTaskAction(v, noticeId, noticeFromFunc, { collaboratorIds, checklist: checklistFromDraft(checklist) });
      // a tarefa já existe: se a etiqueta falhar, segue para ela, onde dá para marcar de novo (evita criar em dobro)
      if (created.ok && created.data && labelIds.length) await setTaskClassificationAction(created.data.id, { typeId: "", labelIds });
      return created;
    },
    onSuccess: (data) => {
      flash("Tarefa salva.");
      if (onClose) return onClose(true);
      router.replace(`/tarefas/${data?.id ?? taskId}`);
      router.refresh();
    },
  });
  const err = (n: keyof TaskInput) => fieldError(form, n);
  const clientId = form.watch("clientId");
  const initialCase = cases.find((c) => c.id === initial.caseId);
  const [caseLabel, setCaseLabel] = React.useState(initialCase ? `${initialCase.title}${initialCase.number ? ` (${initialCase.number})` : ""}` : initial.caseId ? "Processo vinculado" : "");

  // criar é rápido: título, data e responsável; o resto fica em "Mais opções"
  const compact = !taskId;
  // na página, o que já veio preenchido pelo link (cliente/processo) fica à vista para conferir
  const [more, setMore] = React.useState(!onClose && Boolean(initial.clientId || initial.caseId || initial.description));
  const setDue = (days: number | "week") => {
    const today = todayYmd(Intl.DateTimeFormat().resolvedOptions().timeZone);
    // "Semana que vem" = a próxima segunda-feira
    form.setValue("dueDate", addDays(today, days === "week" ? 7 - ((weekday(today) + 6) % 7) : days), { shouldDirty: true, shouldValidate: true });
  };
  const hiddenError = (["description", "status", "priority", "clientId", "caseId"] as const).some((n) => err(n));
  const titleField = (
    <>
          <div className="md:col-span-2">
            <Field label="Título" htmlFor="title" required error={err("title")}>
              <Input id="title" aria-invalid={Boolean(err("title"))} {...form.register("title")} />
            </Field>
          </div>
    </>
  );
  const descriptionField = (
    <>
          <div className="md:col-span-2">
            <Field label="Descrição" htmlFor="description" error={err("description")}>
              <Textarea id="description" rows={4} {...form.register("description")} />
            </Field>
          </div>
    </>
  );
  const stateFields = (
    <>
          <Field label="Situação" htmlFor="status" error={err("status")}>
            <Select id="status" {...form.register("status")}>
              {TASK_STATUSES.map((s) => (
                <option key={s} value={s}>{TASK_STATUS_LABEL[s]}</option>
              ))}
            </Select>
          </Field>
          <Field label="Prioridade" htmlFor="priority" error={err("priority")}>
            <Select id="priority" {...form.register("priority")}>
              {TASK_PRIORITIES.map((s) => (
                <option key={s} value={s}>{TASK_PRIORITY_LABEL[s]}</option>
              ))}
            </Select>
          </Field>
    </>
  );
  const dueFields = (
    <>
          <div className="space-y-2">
            <Field label="Vencimento" htmlFor="dueDate" error={err("dueDate")}>
              <Input id="dueDate" type="date" aria-invalid={Boolean(err("dueDate"))} {...form.register("dueDate")} />
            </Field>
            <div role="group" aria-label="Atalhos de data" className="flex flex-wrap gap-1.5">
              {([["Hoje", 0], ["Amanhã", 1], ["Em 3 dias", 3], ["Semana que vem", "week"]] as const).map(([label, days]) => (
                <Button key={label} variant="secondary" size="sm" onClick={() => setDue(days)}>{label}</Button>
              ))}
            </div>
          </div>
          <Field label="Responsável" htmlFor="assigneeId" error={err("assigneeId")}>
            <Select id="assigneeId" {...form.register("assigneeId")}>
              <option value="">Sem responsável</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </Select>
          </Field>
    </>
  );
  const linkFields = (
    <>
          <Field label="Cliente" htmlFor="clientId" error={err("clientId")} hint="Opcional.">
            <ClientPicker
              id="clientId"
              value={clientId}
              label={clientLabel}
              invalid={Boolean(err("clientId"))}
              onChange={(id, label) => {
                form.setValue("clientId", id, { shouldDirty: true });
                setClientLabel(label);
                // trocou o cliente: o processo escolhido pode não ser dele
                form.setValue("caseId", "", { shouldDirty: true });
                setCaseLabel("");
              }}
            />
          </Field>
          <Field label="Processo" htmlFor="caseId" error={err("caseId")} hint={clientId ? "Só os processos deste cliente." : "Opcional. Escolha o cliente para ver só os processos dele."}>
            <CasePicker
              key={clientId}
              clientId={clientId || null}
              id="caseId"
              value={form.watch("caseId") ?? ""}
              label={caseLabel}
              invalid={Boolean(err("caseId"))}
              onChange={(id, label, client) => {
                form.setValue("caseId", id, { shouldDirty: true });
                setCaseLabel(label);
                // o cliente do processo vem junto
                if (client) {
                  form.setValue("clientId", client.id, { shouldDirty: true });
                  setClientLabel(client.name);
                }
              }}
            />
          </Field>
          {labels ? (
            <div className="md:col-span-2">
              <LabelPicker labels={labels} value={labelIds} onChange={setLabelIds} disabled={pending} />
            </div>
          ) : null}
          {taskId ? null : (
            <>
              <div className="md:col-span-2">
                <CollaboratorPicker members={members} value={collaboratorIds} onChange={setCollaboratorIds} disabled={pending} />
              </div>
              <div className="md:col-span-2">
                <ChecklistBuilder value={checklist} onChange={setChecklist} disabled={pending} />
              </div>
            </>
          )}
    </>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Card>
        {compact ? (
          <CardBody className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {titleField}
              {dueFields}
            </div>
            <details open={more || hiddenError} onToggle={(e) => setMore(e.currentTarget.open)}>
              <summary className="cursor-pointer text-sm font-medium text-primary-text">Mais opções</summary>
              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
                {descriptionField}
                {stateFields}
                {linkFields}
              </div>
            </details>
          </CardBody>
        ) : (
          <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {titleField}
            {descriptionField}
            {stateFields}
            {dueFields}
            {linkFields}
          </CardBody>
        )}
      </Card>
      <div className={onClose && compact ? "sticky bottom-0 -mx-4 -mb-4 flex gap-2 border-t border-border bg-bg px-4 py-3 sm:-mx-5 sm:-mb-5 sm:px-5" : compact ? "sticky bottom-0 z-10 flex gap-2 border-t border-border bg-bg py-3" : "flex gap-2"}>
        <Button type="submit" loading={pending}>{taskId ? "Salvar alterações" : "Salvar tarefa"}</Button>
        <Button variant="ghost" onClick={() => confirmLeave(() => (onClose ? onClose(false) : router.back()))} disabled={pending}>Cancelar</Button>
      </div>
    </form>
  );
}
