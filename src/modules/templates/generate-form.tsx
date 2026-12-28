"use client";

import { confirmLeave } from "@/components/forms/leave-guard";
import { CaseSearchField, caseLabelOf } from "@/modules/cases/case-search-field";
import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { ClientPicker } from "@/modules/clients/client-picker";
import { generateDocumentAction } from "./actions";
import { generateSchema, type GenerateInput } from "./schemas";

export function GenerateForm({
  templates,
  cases,
  letterheads,
  initial,
  initialClientLabel = "",
}: {
  templates: { id: string; name: string }[];
  letterheads: { id: string; name: string; isDefault: boolean }[];
  cases: { id: string; title: string; number: string | null }[];
  initial: GenerateInput;
  initialClientLabel?: string;
}) {
  const router = useRouter();
  const [clientLabel, setClientLabel] = React.useState(initialClientLabel);
  const { form, submit, pending, message } = useServerForm<GenerateInput, { id: string; missing: string[] }>({
    schema: generateSchema,
    defaultValues: { ...initial, letterheadId: initial.letterheadId ?? "" },
    action: generateDocumentAction,
    onSuccess: (data) => {
      const q = data && data.missing.length ? `?faltam=${encodeURIComponent(data.missing.join("|"))}` : "";
      router.replace(`/documentos/${data?.id}${q}`);
      router.refresh();
    },
  });
  const err = (n: keyof GenerateInput) => fieldError(form, n);
  const target = form.watch("target");
  const clientId = form.watch("clientId");

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {message ? <Alert tone="error">{message}</Alert> : null}
      <Card>
        <CardBody className="grid gap-4 md:grid-cols-2">
          <Field label="Modelo" htmlFor="gen-template" required error={err("templateId")}>
            <Select id="gen-template" aria-invalid={Boolean(err("templateId"))} {...form.register("templateId")}>
              <option value="">Escolha um modelo…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Título do documento" htmlFor="gen-title" error={err("title")} hint="Opcional. Padrão: nome do modelo.">
            <Input id="gen-title" {...form.register("title")} />
          </Field>
          <Field label="Timbrado" htmlFor="gen-letterhead" error={err("letterheadId")} hint="Cabeçalho, rodapé e logo do documento.">
            <Select id="gen-letterhead" {...form.register("letterheadId")}>
              <option value="">{letterheads.find((l) => l.isDefault) ? `Padrão (${letterheads.find((l) => l.isDefault)!.name})` : "Sem timbrado"}</option>
              {letterheads.some((l) => l.isDefault) ? <option value="none">Sem timbrado</option> : null}
              {letterheads.filter((l) => !l.isDefault).map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Salvar em" htmlFor="gen-target" error={err("target")}>
            <Select id="gen-target" {...form.register("target")}>
              <option value="case">Um processo (usa dados do processo e do cliente vinculado)</option>
              <option value="client">Um cliente</option>
            </Select>
          </Field>
          {target === "case" ? (
            <Field label="Processo" htmlFor="gen-case" required error={err("caseId")} hint="Busque pelo nome ou pelo número do processo.">
              <CaseSearchField id="gen-case" value={form.watch("caseId") ?? ""} initialLabel={caseLabelOf(cases, form.getValues("caseId") ?? "")} invalid={Boolean(err("caseId"))} onChange={(v) => form.setValue("caseId", v, { shouldDirty: true })} />
            </Field>
          ) : (
            <Field label="Cliente" htmlFor="gen-client" required error={err("clientId")}>
              <ClientPicker
                id="gen-client"
                value={clientId}
                label={clientLabel}
                invalid={Boolean(err("clientId"))}
                onChange={(id, label) => {
                  form.setValue("clientId", id, { shouldDirty: true });
                  setClientLabel(label);
                }}
              />
            </Field>
          )}
        </CardBody>
      </Card>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={pending}>Gerar documento (.docx)</Button>
        <Button
          variant="secondary"
          onClick={() => {
            const v = form.getValues();
            const q = new URLSearchParams({ modelo: v.templateId });
            if (v.target === "case" && v.caseId) q.set("processo", v.caseId);
            if (v.target === "client" && v.clientId) q.set("cliente", v.clientId);
            if (v.title) q.set("titulo", v.title);
            if (v.letterheadId) q.set("timbrado", v.letterheadId);
            if (!v.templateId || (!q.get("processo") && !q.get("cliente"))) {
              void form.trigger();
              return;
            }
            window.open(`/api/templates/preview?${q.toString()}`, "_blank", "noopener");
          }}
          disabled={pending}
        >
          Pré-visualizar em PDF
        </Button>
        <Button variant="ghost" onClick={() => confirmLeave(() => router.back())} disabled={pending}>Cancelar</Button>
      </div>
    </form>
  );
}
