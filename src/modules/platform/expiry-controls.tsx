"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { Input, Select } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import type { ActionState } from "@/lib/validation/common";
import { createExpiryAction, deleteExpiryAction, renewExpiryAction } from "./expiry-actions";

function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const run = (fn: () => Promise<ActionState>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await safeAction(fn);
      if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
      else after?.();
      if (!r.offline) router.refresh();
    });
  };
  return { run, pending, error };
}

const empty = { name: "", kind: "TOKEN", expiresOn: "", warnDays: "30" };

export function ExpiryForm({ kinds }: { kinds: [string, string][] }) {
  const { run, pending, error } = useRun();
  const [v, setV] = React.useState(empty);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));
  return (
    <form className="space-y-2 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); run(() => createExpiryAction({ ...v, warnDays: Number(v.warnDays) }), () => setV(empty)); }}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <p className="text-xs text-muted">Cadastrar um prazo. Escreva só o nome e a data: <strong>nunca cole a chave ou a senha</strong>.</p>
      <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end">
        <label className="text-xs text-muted">Nome<Input value={v.name} onChange={set("name")} required maxLength={80} placeholder="Ex.: Token do WhatsApp" /></label>
        <label className="text-xs text-muted">Tipo<Select value={v.kind} onChange={set("kind")}>{kinds.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</Select></label>
        <label className="text-xs text-muted">Vence em<Input type="date" value={v.expiresOn} onChange={set("expiresOn")} required /></label>
        <label className="text-xs text-muted">Avisar (dias antes)<Input type="number" min={1} max={365} value={v.warnDays} onChange={set("warnDays")} required /></label>
        <Button type="submit" size="sm" loading={pending}>Adicionar</Button>
      </div>
    </form>
  );
}

export function ExpiryRowControls({ id, name, expiresOn }: { id: string; name: string; expiresOn: string }) {
  const { run, pending, error } = useRun();
  const [date, setDate] = React.useState(expiresOn);
  return (
    <div className="space-y-1">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" aria-label={`Nova data de ${name}`} value={date} onChange={(e) => setDate(e.target.value)} className="!w-40" />
        <Button size="sm" variant="secondary" loading={pending} disabled={!date || date === expiresOn} onClick={() => run(() => renewExpiryAction(id, date))}>Renovado</Button>
        <ConfirmAction label="Remover" description={`“${name}” sai da lista e deixa de avisar.`} action={() => deleteExpiryAction(id)} />
      </div>
    </div>
  );
}
