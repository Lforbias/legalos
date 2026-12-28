"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { applyMask, maskCpf, maskPhone } from "@/lib/format/mask";
import { safeAction } from "@/lib/safe-action";
import { createClientAction } from "./actions";
import { CLIENT_TYPE_LABEL, clientSchema, type ClientInput } from "./schemas";

/**
 * Cadastro curto por cima da tela, sem perder o que já foi preenchido. Não usa `<form>`: o seletor de cliente
 * vive dentro de outros formulários, e Enter aqui não pode salvar o de trás.
 */
export function QuickClientDialog({ initialName, onClose, onCreated }: { initialName: string; onClose: () => void; onCreated: (c: { id: string; name: string }) => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const uid = React.useId();
  const [v, setV] = React.useState({ type: "PERSON" as ClientInput["type"], name: initialName, document: "", phone: "" });
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  React.useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  const save = () => {
    setError(null);
    const input: ClientInput = {
      ...v, status: "ACTIVE", tradeName: "", email: "", birthDate: "", rg: "", maritalStatus: "", nationality: "", profession: "", tags: "", notes: "",
      addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
    };
    const parsed = clientSchema.safeParse(input);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Confira os dados.");
    start(async () => {
      const r = await safeAction(() => createClientAction(input));
      if (!r.ok || !r.data) return setError((!r.ok && r.message) || "Não foi possível cadastrar.");
      onCreated({ id: (r.data as { id: string }).id, name: v.name.trim() });
    });
  };

  return (
    // os eventos do React sobem pela árvore: fechar esta janela não pode fechar a de trás
    <dialog
      ref={ref}
      aria-label="Cadastrar cliente"
      onClose={(e) => { e.stopPropagation(); onClose(); }}
      onCancel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); save(); }
      }}
      className="m-auto w-[min(420px,calc(100vw-24px))] rounded-2xl border border-border bg-bg p-0 text-left text-fg shadow-2xl backdrop:bg-black/50"
    >
      <div className="space-y-3 p-5">
        <h2 className="text-base font-semibold">Cadastrar cliente</h2>
        {error ? <Alert tone="error">{error}</Alert> : null}
        <Field label="Tipo de pessoa" htmlFor={`${uid}-type`}>
          <Select id={`${uid}-type`} value={v.type} onChange={(e) => setV({ ...v, type: e.target.value as ClientInput["type"], document: "" })}>
            {Object.entries(CLIENT_TYPE_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
        </Field>
        <Field label={v.type === "PERSON" ? "Nome completo" : "Razão social"} htmlFor={`${uid}-name`} required>
          <Input id={`${uid}-name`} value={v.name} autoFocus onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Field>
        <Field label={v.type === "PERSON" ? "CPF (opcional)" : "CNPJ (opcional)"} htmlFor={`${uid}-doc`}>
          <Input id={`${uid}-doc`} value={v.document} autoComplete="off" onChange={(e) => { if (v.type === "PERSON") applyMask(e.target, maskCpf); setV({ ...v, document: e.target.value }); }} />
        </Field>
        <Field label="Telefone / WhatsApp (opcional)" htmlFor={`${uid}-phone`}>
          <Input id={`${uid}-phone`} inputMode="tel" value={v.phone} autoComplete="off" onChange={(e) => { applyMask(e.target, maskPhone); setV({ ...v, phone: e.target.value }); }} />
        </Field>
        <div className="flex gap-2">
          <Button size="sm" loading={pending} onClick={save}>Cadastrar e usar</Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => ref.current?.close()}>Cancelar</Button>
        </div>
      </div>
    </dialog>
  );
}
