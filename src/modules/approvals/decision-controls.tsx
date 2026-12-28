"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { decideProposalAction } from "./actions";

export function ProposalDecision({ id }: { id: string }) {
  const router = useRouter();
  const [note, setNote] = React.useState("");
  const [pending, setPending] = React.useState<"APPROVED" | "REJECTED" | null>(null);
  const [error, setError] = React.useState("");

  async function decide(decision: "APPROVED" | "REJECTED") {
    setPending(decision);
    setError("");
    const r = await decideProposalAction(id, decision, note);
    setPending(null);
    if (!r.ok) return setError(r.message ?? "Não foi possível salvar.");
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <label htmlFor={`prop-note-${id}`} className="block text-xs text-muted">Observação para quem vai fazer (opcional)</label>
      <Textarea id={`prop-note-${id}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" loading={pending === "APPROVED"} disabled={pending !== null} onClick={() => decide("APPROVED")} data-testid="proposal-approve">Aprovar</Button>
        <Button size="sm" variant="secondary" loading={pending === "REJECTED"} disabled={pending !== null} onClick={() => decide("REJECTED")} data-testid="proposal-reject">Recusar</Button>
      </div>
    </div>
  );
}
