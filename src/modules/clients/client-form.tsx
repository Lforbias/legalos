"use client";

import { flash } from "@/components/ui/flash";
import { FormErrorSummary } from "@/components/forms/error-summary";
import { confirmLeave } from "@/components/forms/leave-guard";
import { useRouter } from "next/navigation";
import * as React from "react";
import { fieldError, useServerForm } from "@/components/forms/use-server-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { applyMask, maskCep, maskCpf, maskPhone } from "@/lib/format/mask";
import { UF_LIST } from "@/lib/validation/br-states";
import { createClientAction, lookupCepAction, updateClientAction } from "./actions";
import { CLIENT_STATUS_LABEL, CLIENT_TYPE_LABEL, clientSchema, type ClientInput } from "./schemas";

export const EMPTY_CLIENT: ClientInput = {
  type: "PERSON", status: "ACTIVE", name: "", tradeName: "", document: "", email: "", phone: "", birthDate: "", rg: "", maritalStatus: "", nationality: "", profession: "", tags: "", notes: "",
  addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
};

export function ClientForm({ clientId, initial, initialName }: { clientId?: string; initial: ClientInput; initialName?: string }) {
  const router = useRouter();
  const editing = Boolean(clientId);
  // o cadastro guarda só os dígitos: mostra já formatado (CNPJ alfanumérico fica como está)
  const base = initialName ? { ...initial, name: initialName } : initial;
  const formatted = { ...base, document: base.type === "PERSON" ? maskCpf(base.document) : base.document, phone: maskPhone(base.phone), addressZip: maskCep(base.addressZip) };
  const { form, submit, pending, message } = useServerForm<ClientInput, { id: string }>({
    schema: clientSchema,
    // o nome digitado noutra tela chega à parte: `initial` pode ser o EMPTY_CLIENT deste módulo, que o servidor não consegue copiar
    defaultValues: formatted,
    action: (v) => (clientId ? updateClientAction(clientId, v) : createClientAction(v)),
    onSuccess: (data) => {
      flash("Cliente salvo.");
      router.replace(`/clientes/${data?.id ?? clientId}`);
      router.refresh();
    },
  });
  const type = form.watch("type");
  const isPerson = type === "PERSON";
  const err = (n: keyof ClientInput) => fieldError(form, n);
  const masked = (n: "document" | "phone" | "addressZip", mask: (v: string) => string) => {
    const field = form.register(n);
    return { ...field, onChange: (e: React.ChangeEvent<HTMLInputElement>) => { applyMask(e.target, mask); return field.onChange(e); } };
  };

  const zip = masked("addressZip", maskCep);
  const searched = React.useRef(formatted.addressZip.replace(/\D/g, ""));
  const [zipMissing, setZipMissing] = React.useState(false);
  const fillFromZip = async (value: string) => {
    const cep = value.replace(/\D/g, "");
    if (cep.length !== 8 || cep === searched.current) return;
    searched.current = cep;
    const found = await lookupCepAction(cep).then((r) => (r.ok ? (r.data ?? null) : null), () => null);
    if (searched.current !== cep) return;
    setZipMissing(!found);
    if (!found) return;
    const fields = { addressStreet: found.street, addressDistrict: found.district, addressCity: found.city, addressState: found.state };
    for (const [name, v] of Object.entries(fields)) if (v) form.setValue(name as keyof typeof fields, v, { shouldDirty: true, shouldValidate: true });
  };

  const typeField = (
    <Field label="Tipo de pessoa" htmlFor="type" error={err("type")} hint={editing ? "O tipo não pode ser alterado depois do cadastro." : undefined}>
      <Select id="type" disabled={editing} {...form.register("type")}>
        {Object.entries(CLIENT_TYPE_LABEL).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </Select>
    </Field>
  );
  const statusField = (
    <Field label="Situação" htmlFor="status" error={err("status")}>
      <Select id="status" {...form.register("status")}>
        {Object.entries(CLIENT_STATUS_LABEL).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </Select>
    </Field>
  );
  const nameField = (
    <Field label={isPerson ? "Nome completo" : "Razão social"} htmlFor="name" required error={err("name")}>
      <Input id="name" aria-invalid={Boolean(err("name"))} {...form.register("name")} />
    </Field>
  );
  const tradeField = (
    <Field label={isPerson ? "Nome social / como prefere ser chamado" : "Nome fantasia"} htmlFor="tradeName" error={err("tradeName")}>
      <Input id="tradeName" {...form.register("tradeName")} />
    </Field>
  );
  const documentField = (
    <Field
      label={isPerson ? "CPF" : "CNPJ"}
      htmlFor="document"
      error={err("document")}
      hint={isPerson ? "Opcional. Validado pelos dígitos verificadores." : "Opcional. Aceita CNPJ numérico e alfanumérico."}
    >
      <Input id="document" inputMode={isPerson ? "numeric" : "text"} autoComplete="off" aria-invalid={Boolean(err("document"))} placeholder={isPerson ? "000.000.000-00" : "00.000.000/0000-00"} {...(isPerson ? masked("document", maskCpf) : form.register("document"))} />
    </Field>
  );
  const birthField = isPerson ? (
      <Field label="Data de nascimento" htmlFor="birthDate" error={err("birthDate")}>
        <Input id="birthDate" type="date" {...form.register("birthDate")} />
      </Field>
    ) : null;
  const civilFields = isPerson ? (
      <>
        <Field label="RG" htmlFor="rg" error={err("rg")}>
          <Input id="rg" autoComplete="off" {...form.register("rg")} />
        </Field>
        <Field label="Estado civil" htmlFor="maritalStatus" error={err("maritalStatus")} hint="Ex.: solteiro(a), casado(a), divorciado(a), viúvo(a), união estável.">
          <Input id="maritalStatus" autoComplete="off" {...form.register("maritalStatus")} />
        </Field>
        <Field label="Nacionalidade" htmlFor="nationality" error={err("nationality")}>
          <Input id="nationality" autoComplete="off" {...form.register("nationality")} />
        </Field>
        <Field label="Profissão" htmlFor="profession" error={err("profession")}>
          <Input id="profession" autoComplete="off" {...form.register("profession")} />
        </Field>
      </>
    ) : null;
  const emailField = (
    <Field label="E-mail" htmlFor="email" error={err("email")}>
      <Input id="email" type="email" autoComplete="off" {...form.register("email")} />
    </Field>
  );
  const phoneField = (
    <Field label="Telefone / WhatsApp" htmlFor="phone" error={err("phone")}>
      <Input id="phone" inputMode="tel" autoComplete="off" placeholder="(11) 98765-4321" {...masked("phone", maskPhone)} />
    </Field>
  );
  const addressCard = (
<Card>
  <CardHeader title="Endereço" />
  <CardBody className="grid gap-4 md:grid-cols-6">
    <div className="md:col-span-2">
      <Field label="CEP" htmlFor="addressZip" error={err("addressZip")} hint={zipMissing ? "CEP não encontrado: digite o endereço." : "Preenche rua, bairro, cidade e UF."}>
        <Input id="addressZip" inputMode="numeric" placeholder="00000-000" {...zip} onBlur={(e) => { void zip.onBlur(e); void fillFromZip(e.target.value); }} />
      </Field>
    </div>
    <div className="md:col-span-3">
      <Field label="Logradouro" htmlFor="addressStreet" error={err("addressStreet")}>
        <Input id="addressStreet" {...form.register("addressStreet")} />
      </Field>
    </div>
    <div className="md:col-span-1">
      <Field label="Número" htmlFor="addressNumber" error={err("addressNumber")}>
        <Input id="addressNumber" {...form.register("addressNumber")} />
      </Field>
    </div>
    <div className="md:col-span-2">
      <Field label="Complemento" htmlFor="addressComplement" error={err("addressComplement")}>
        <Input id="addressComplement" {...form.register("addressComplement")} />
      </Field>
    </div>
    <div className="md:col-span-2">
      <Field label="Bairro" htmlFor="addressDistrict" error={err("addressDistrict")}>
        <Input id="addressDistrict" {...form.register("addressDistrict")} />
      </Field>
    </div>
    <div className="md:col-span-1">
      <Field label="Cidade" htmlFor="addressCity" error={err("addressCity")}>
        <Input id="addressCity" {...form.register("addressCity")} />
      </Field>
    </div>
    <div className="md:col-span-1">
      <Field label="UF" htmlFor="addressState" error={err("addressState")}>
        <Select id="addressState" {...form.register("addressState")}>
          <option value="">—</option>
          {UF_LIST.map((uf) => (
            <option key={uf} value={uf}>
              {uf}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  </CardBody>
</Card>
  );
  const notesCard = (
<Card>
  <CardHeader title="Classificação e observações" />
  <CardBody className="grid gap-4">
    <Field label="Etiquetas" htmlFor="tags" error={err("tags")} hint="Separe por vírgula. Até 10 etiquetas.">
      <Input id="tags" {...form.register("tags")} />
    </Field>
    <Field label="Observações internas" htmlFor="notes" error={err("notes")}>
      <Textarea id="notes" rows={4} {...form.register("notes")} />
    </Field>
  </CardBody>
</Card>
  );
  // no cadastro novo, o que está recolhido em "Completar dados" abre sozinho se tiver erro
  const [more, setMore] = React.useState(false);
  const essential = ["type", "name", "phone", "document", "email"];
  const hiddenError = Object.keys(form.formState.errors).some((k) => !essential.includes(k));

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {editing ? (
        <>
          <Card>
            <CardHeader title="Identificação" />
            <CardBody className="grid gap-4 md:grid-cols-2">
              {typeField}
              {statusField}
              {nameField}
              {tradeField}
              {documentField}
              {birthField}
              {civilFields}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Contato principal" description="Contatos adicionais (pessoas de referência) são cadastrados no perfil do cliente." />
            <CardBody className="grid gap-4 md:grid-cols-2">
              {emailField}
              {phoneField}
            </CardBody>
          </Card>
          {addressCard}
          {notesCard}
        </>
      ) : (
        <>
          <Card>
            <CardBody className="grid gap-4 md:grid-cols-2">
              {typeField}
              {nameField}
              {phoneField}
              {documentField}
              {emailField}
            </CardBody>
          </Card>
          <details open={more || hiddenError} onToggle={(e) => setMore(e.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium text-primary-text">Completar dados</summary>
            <p className="mt-1 text-xs text-muted">Pode ficar para depois: são usados em procurações e contratos.</p>
            <div className="mt-3 space-y-4">
              <Card>
                <CardBody className="grid gap-4 md:grid-cols-2">
                  {statusField}
                  {tradeField}
                  {birthField}
                  {civilFields}
                </CardBody>
              </Card>
              {addressCard}
              {notesCard}
            </div>
          </details>
        </>
      )}

      {message ? <Alert tone="error">{message}</Alert> : null}
      <FormErrorSummary errors={form.formState.errors} labels={{ name: isPerson ? "Nome completo" : "Razão social", document: isPerson ? "CPF" : "CNPJ", email: "E-mail", phone: "Telefone / WhatsApp", birthDate: "Data de nascimento", addressZip: "CEP", tags: "Etiquetas" }} />
      <div className="sticky bottom-0 z-10 flex gap-2 border-t border-border bg-bg py-3">
        <Button type="submit" loading={pending}>
          {editing ? "Salvar alterações" : "Salvar cliente"}
        </Button>
        <Button variant="ghost" onClick={() => confirmLeave(() => router.push(clientId ? `/clientes/${clientId}` : "/clientes"))} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
