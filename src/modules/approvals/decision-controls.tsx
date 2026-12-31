"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { decideProposalAction } from "./actions";

export function ProposalDecision({ id, risky = false }: { id: string; risky?: boolean }) {
  const router = useRouter();
  const [note, setNote] = React.useState("");
  const [rollback, setRollback] = React.useState("");
  const [pending, setPending] = React.useState<"APPROVED" | "REJECTED" | null>(null);
  const [error, setError] = React.useState("");
  const [checked, setChecked] = React.useState(false);
  const [publishAt, setPublishAt] = React.useState("");

  async function decide(decision: "APPROVED" | "REJECTED") {
    setPending(decision);
    setError("");
    const r = await decideProposalAction(id, decision, note, rollback, checked, publishAt);
    setPending(null);
    if (!r.ok) return setError(r.message ?? "Não foi possível salvar.");
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <label htmlFor={`prop-note-${id}`} className="block text-xs text-muted">Observação para quem vai fazer (opcional)</label>
      <Textarea id={`prop-note-${id}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      <label htmlFor={`prop-back-${id}`} className="block text-xs text-muted">Como desfazer se der errado (obrigatório para aprovar)</label>
      <Textarea id={`prop-back-${id}`} rows={2} maxLength={2000} value={rollback} onChange={(e) => setRollback(e.target.value)} placeholder="Ex.: desligar o interruptor e voltar a versão anterior" />
      <label htmlFor={`prop-at-${id}`} className="block text-xs text-muted">Só fazer a partir de (opcional, horário de Brasília)</label>
      <input id={`prop-at-${id}`} type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm" />
      {risky ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> Conferi: mexe em dinheiro, acesso ou dados</label> : null}
      <div className="flex gap-2">
        <Button size="sm" loading={pending === "APPROVED"} disabled={pending !== null} onClick={() => decide("APPROVED")} data-testid="proposal-approve">Aprovar</Button>
        <Button size="sm" variant="secondary" loading={pending === "REJECTED"} disabled={pending !== null} onClick={() => decide("REJECTED")} data-testid="proposal-reject">Recusar</Button>
      </div>
    </div>
  );
}
