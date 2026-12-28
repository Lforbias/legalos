"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";


export const LABEL_TONE = { gray: "neutral", blue: "info", green: "success", amber: "warning", red: "danger", purple: "accent" } as const;

export function LabelBadge({ name, color }: { name: string; color: string }) {
  return <Badge tone={LABEL_TONE[color as keyof typeof LABEL_TONE] ?? "neutral"}>{name}</Badge>;
}

export type PickerLabel = { id: string; name: string; color: string };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Escolha de etiquetas com busca (ignora acento e maiúscula). As já marcadas continuam visíveis durante a busca. */
export function LabelPicker({ labels, value, onChange, disabled }: { labels: PickerLabel[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const [q, setQ] = React.useState("");
  const id = React.useId();
  const term = norm(q.trim());
  const shown = labels.filter((l) => value.includes(l.id) || norm(l.name).includes(term));

  return (
    <fieldset disabled={disabled}>
      <legend className="text-xs text-muted">Etiquetas</legend>
      {labels.length === 0 ? (
        <p className="text-xs text-muted">Nenhuma etiqueta cadastrada (Configurações → Tarefas).</p>
      ) : (
        <>
          <label htmlFor={id} className="sr-only">Buscar etiqueta</label>
          {/* Enter na busca não pode enviar o formulário da tarefa */}
          <Input id={id} type="search" value={q} placeholder="Buscar etiqueta" className="mt-1" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
          <div className="mt-2 flex max-h-40 flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto">
            {shown.map((l) => (
              <label key={l.id} className="inline-flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={value.includes(l.id)} onChange={(e) => onChange(e.target.checked ? [...value, l.id] : value.filter((x) => x !== l.id))} />
                <LabelBadge name={l.name} color={l.color} />
              </label>
            ))}
          </div>
          {term && !labels.some((l) => norm(l.name).includes(term)) ? <p role="status" className="mt-1 text-xs text-muted">Nenhuma etiqueta com esse nome.</p> : null}
        </>
      )}
    </fieldset>
  );
}
