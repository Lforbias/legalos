"use client";

import { flash } from "@/components/ui/flash";
import { confirmLeave } from "@/components/forms/leave-guard";
import { useRouter } from "next/navigation";
import * as React from "react";
import { moneyField } from "@/components/forms/money-field";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { createEntryAction, updateEntryAction } from "./actions";
import { ENTRY_KIND_LABEL, ENTRY_KINDS, ENTRY_TYPE_LABEL, ENTRY_TYPES, entrySchema, type EntryInput } from "./schemas";

type Opt = { id: string; name: string };

export function EntryForm({
  entryId,
  initial,
  accounts,
  categories,
  costCenters,
  collaborators = [],
  caseLabel,
  clientLabel,
  locked,
}: {
  entryId?: string;
  initial: EntryInput;
  accounts: Opt[];
  categories: Opt[];
  costCenters: Opt[];
  collaborators?: Opt[];
  /** Rótulo do processo já escolhido; `null` = a pessoa não vê processos (campo some). */
  caseLabel: string | null;
  clientLabel: string;
  /** Na edição, o tipo (a receber/a pagar) não muda. */
  locked?: boolean;
}) {
  const router = useRouter();
  const [label, setLabel] = React.useState(clientLabel);
  const [caseText, setCaseText] = React.useState(caseLabel ?? "");
  const { form, submit, pending, message } = useServerForm<EntryInput, { id: string; count: number }>({
    schema: entrySchema,
    defaultValues: initial,
    action: async (v) => {
      if (!entryId) return createEntryAction(v);
      const r = await updateEntryAction(entryId, v);
      return { ...r, data: r.ok ? { id: entryId, count: 1 } : undefined };
    },
    onSuccess: (d) => {
      flash("Lançamento salvo.");
      router.replace(entryId ? `/financeiro/lancamentos/${entryId}` : d && d.count > 1 ? "/financeiro/lancamentos?status=todos" : `/financeiro/lancamentos/${d?.id ?? ""}`);
      router.refresh();
    },
  });
  const err = (n: keyof EntryInput) => fieldError(form, n);
  const installments = Number(form.watch("installments") || "1");
  const [more, setMore] = React.useState(false);
  const hiddenError = (["type", "issueDate", "accountId", "categoryId", "costCenterId", "counterparty", "notes"] as const).some((n) => err(n));
  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Card>
        <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Tipo de lançamento" htmlFor="fe-kind" error={err("kind")}>
            <Select id="fe-kind" disabled={locked} {...form.register("kind")}>
              {ENTRY_KINDS.map((k) => (
                <option key={k} value={k}>{ENTRY_KIND_LABEL[k]}</option>
              ))}
            </Select>
          </Field>
          <Field label="Cliente" htmlFor="fe-client" error={err("clientId")}>
            <ClientPicker
              id="fe-client"
              value={form.watch("clientId")}
              label={label}
              onChange={(id, l) => {
                form.setValue("clientId", id, { shouldDirty: true });
                setLabel(l);
                // Trocou de cliente: o processo escolhido pode não ser dele; escolha de novo entre os processos do cliente.
                if (id && form.getValues("caseId")) {
                  form.setValue("caseId", "", { shouldDirty: true });
                  setCaseText("");
                }
              }}
              invalid={Boolean(err("clientId"))}
            />
          </Field>
          {caseLabel !== null ? (
            <Field label="Processo" htmlFor="fe-case" error={err("caseId")} hint={form.watch("clientId") ? "Só os processos em que o cliente é parte." : undefined}>
              <CasePicker
                id="fe-case"
                value={form.watch("caseId")}
                label={caseText}
                clientId={form.watch("clientId") || null}
                onChange={(id, l, client) => {
                  form.setValue("caseId", id, { shouldDirty: true });
                  setCaseText(l);
                  // Processo escolhido sem cliente: preenche com o cliente do processo.
                  if (client && !form.getValues("clientId")) {
                    form.setValue("clientId", client.id, { shouldDirty: true });
                    setLabel(client.name);
                  }
                }}
                invalid={Boolean(err("caseId"))}
              />
            </Field>
          ) : null}
          <div className="md:col-span-2">
            <Field label="Descrição" htmlFor="fe-desc" required error={err("description")}>
              <Input id="fe-desc" aria-invalid={Boolean(err("description"))} {...form.register("description")} />
            </Field>
          </div>
          <Field label={entryId ? "Valor (R$)" : installments > 1 ? "Valor total (R$)" : "Valor (R$)"} htmlFor="fe-amount" required error={err("amount")}>
            <Input id="fe-amount" inputMode="decimal" placeholder="0,00" aria-invalid={Boolean(err("amount"))} {...moneyField(form.register("amount"))} />
          </Field>
          {entryId ? null : (
            <Field label="Parcelas" htmlFor="fe-inst" error={err("installments")} hint="Mensais, a partir do 1º vencimento. O total é dividido sem perder centavos.">
              <Input id="fe-inst" inputMode="numeric" {...form.register("installments")} />
            </Field>
          )}
          <Field label={installments > 1 && !entryId ? "Vencimento da 1ª parcela" : "Vencimento"} htmlFor="fe-due" required error={err("dueDate")}>
            <Input id="fe-due" type="date" {...form.register("dueDate")} />
          </Field>
          {collaborators.length ? (
            <Field label="Colaborador" htmlFor="fe-member" error={err("memberUserId")} hint="Opcional. A pessoa vê este lançamento em Meu financeiro. Salário e comissão são lançamentos a pagar.">
              <Select id="fe-member" {...form.register("memberUserId")}>
                <option value="">—</option>
                {collaborators.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          <details className="md:col-span-2" open={more || Boolean(entryId) || hiddenError} onToggle={(e) => setMore(e.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium text-primary-text">Mais detalhes</summary>
            <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Natureza" htmlFor="fe-type" error={err("type")}>
            <Select id="fe-type" {...form.register("type")}>
              {ENTRY_TYPES.map((k) => (
                <option key={k} value={k}>{ENTRY_TYPE_LABEL[k]}</option>
              ))}
            </Select>
          </Field>
          <Field label="Emissão" htmlFor="fe-issue" required error={err("issueDate")}>
            <Input id="fe-issue" type="date" {...form.register("issueDate")} />
          </Field>
          <Field label="Conta" htmlFor="fe-account" error={err("accountId")} hint="Opcional. A conta é escolhida de fato na hora da baixa.">
            <Select id="fe-account" {...form.register("accountId")}>
              <option value="">—</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Categoria" htmlFor="fe-cat" error={err("categoryId")}>
            <Select id="fe-cat" {...form.register("categoryId")}>
              <option value="">—</option>
              {categories.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Centro de custo" htmlFor="fe-cc" error={err("costCenterId")}>
            <Select id="fe-cc" {...form.register("costCenterId")}>
              <option value="">—</option>
              {costCenters.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Fornecedor / pagador" htmlFor="fe-cp" error={err("counterparty")}>
            <Input id="fe-cp" {...form.register("counterparty")} />
          </Field>
          <div className="md:col-span-2">
            <Field label="Observações" htmlFor="fe-notes" error={err("notes")}>
              <Textarea id="fe-notes" rows={3} {...form.register("notes")} />
            </Field>
          </div>
            </div>
          </details>
        </CardBody>
      </Card>
      <div className="sticky bottom-0 z-10 flex gap-2 border-t border-border bg-bg py-3">
        <Button type="submit" loading={pending}>{entryId ? "Salvar alterações" : "Salvar lançamento"}</Button>
        <Button variant="ghost" onClick={() => confirmLeave(() => router.back())} disabled={pending}>Cancelar</Button>
      </div>
    </form>
  );
}
