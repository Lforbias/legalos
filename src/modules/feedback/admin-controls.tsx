"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select, Textarea } from "@/components/ui/form";
import { setFeedbackStatusAction } from "./actions";
import { FEEDBACK_STATUS_LABEL, FEEDBACK_STATUSES, type FeedbackStatus } from "./constants";

/** Muda o status e a anotação interna de um reporte (área da plataforma). */
export function FeedbackStatusControl({ id, status, note }: { id: string; status: FeedbackStatus; note: string | null }) {
  const router = useRouter();
  const [value, setValue] = React.useState<FeedbackStatus>(status);
  const [text, setText] = React.useState(note ?? "");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  // referência do que está gravado: atualiza ao salvar (sem esperar a página recarregar)
  const [base, setBase] = React.useState({ status, note: note ?? "" });
  const dirty = value !== base.status || text !== base.note;

  async function save() {
    setPending(true);
    setError("");
    setSaved(false);
    const r = await setFeedbackStatusAction(id, value, text);
    setPending(false);
    if (!r.ok) return setError(r.message ?? "Não foi possível salvar.");
    setBase({ status: value, note: text });
    setSaved(true);
    router.refresh();
  }

  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <label htmlFor={`fb-status-${id}`} className="block text-xs text-muted">Status</label>
      <Select id={`fb-status-${id}`} value={value} onChange={(e) => { setValue(e.target.value as FeedbackStatus); setSaved(false); }} data-testid="feedback-status-select">
        {FEEDBACK_STATUSES.map((s) => <option key={s} value={s}>{FEEDBACK_STATUS_LABEL[s]}</option>)}
      </Select>
      <label htmlFor={`fb-note-${id}`} className="block text-xs text-muted">Anotação interna (o escritório não vê)</label>
      <Textarea id={`fb-note-${id}`} rows={2} maxLength={2000} value={text} onChange={(e) => { setText(e.target.value); setSaved(false); }} />
      {value === "RESOLVED" && base.status !== "RESOLVED" ? <p className="text-xs text-muted">Ao salvar, quem reportou é avisado (uma vez só).</p> : null}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="secondary" loading={pending} disabled={!dirty} onClick={save} data-testid="feedback-status-save">Salvar</Button>
        {saved && !dirty ? <span role="status" className="text-xs text-success">Salvo.</span> : null}
      </div>
    </div>
  );
}
