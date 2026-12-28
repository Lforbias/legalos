"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { closeCaseAction } from "./actions";

export function ClosingForm({ caseId, status, hasLooseEnds }: { caseId: string; status: "CLOSED" | "ARCHIVED"; hasLooseEnds: boolean }) {
  const router = useRouter();
  const [originals, setOriginals] = React.useState("");
  const [originalsNote, setNote] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  const loose = hasLooseEnds || originals === "STILL_HERE";
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        setError(null);
        const r = await safeAction(() => closeCaseAction(caseId, status, { originals, originalsNote, reason }));
        if (!r.ok) return setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível encerrar.");
        router.push(`/processos/${caseId}`);
        router.refresh();
      });
    }}>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Field label="Ficou documento original do cliente no escritório?" htmlFor="originals">
        <Select id="originals" required value={originals} onChange={(e) => setOriginals(e.target.value)}>
          <option value="" disabled>Escolha…</option>
          <option value="NONE">Não ficamos com nenhum original</option>
          <option value="RETURNED">Todos já foram devolvidos</option>
          <option value="STILL_HERE">Ainda há original no escritório</option>
        </Select>
      </Field>
      {originals === "STILL_HERE" ? <Field label="Quais originais?" htmlFor="originals-note"><Textarea id="originals-note" required maxLength={500} rows={2} value={originalsNote} onChange={(e) => setNote(e.target.value)} /></Field> : null}
      {loose ? <Field label="Há pontas soltas. Por que encerrar assim mesmo?" htmlFor="reason"><Textarea id="reason" required minLength={5} maxLength={500} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field> : null}
      <p className="text-xs text-muted">As respostas ficam na linha do tempo do processo.</p>
      <div><Button type="submit" variant={loose ? "danger" : "primary"} loading={pending}>{status === "ARCHIVED" ? "Arquivar" : "Encerrar"}{loose ? " assim mesmo" : ""}</Button></div>
    </form>
  );
}
