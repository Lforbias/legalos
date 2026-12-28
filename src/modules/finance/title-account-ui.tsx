"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import type { ActionState } from "@/lib/validation/common";
import { cancelChargeAction } from "./fee-actions";
import { cancelPixChargeAction } from "./pix-itau-actions";
import { resolveUnappliedMoneyAction } from "./title-account-actions";
import { safeAction } from "@/lib/safe-action";

function useRun() {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const run = (action: () => Promise<ActionState>) =>
    start(async () => {
      setError(null);
      const res = await safeAction(action);
      if (!res.ok) setError(res.fieldErrors?.note?.[0] ?? res.message ?? "Não foi possível concluir.");
      if (!res.offline) router.refresh();
    });
  return { run, error, pending };
}

/** Encerrar no provedor só acontece com o clique de uma pessoa. */
export function CloseChargeButton({ entryId, id, provider, label }: { entryId: string; id: string; provider: "asaas" | "itau"; label: string }) {
  const { run, error, pending } = useRun();
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => (provider === "asaas" ? cancelChargeAction(id, entryId) : cancelPixChargeAction(id, entryId)))}>Encerrar {label}</Button>
      {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
    </span>
  );
}

export function ResolveMoneyForm({ itemKey }: { itemKey: string }) {
  const { run, error, pending } = useRun();
  const [note, setNote] = React.useState("");
  return (
    <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => resolveUnappliedMoneyAction(itemKey, note)); }}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="flex gap-2">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} aria-label="Como foi resolvido" placeholder="Como foi resolvido (devolvido ao cliente, lançado em outro título…)" />
        <Button type="submit" size="sm" variant="secondary" loading={pending}>Marcar como resolvido</Button>
      </div>
    </form>
  );
}
