"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Escolha de colaboradores com busca, no mesmo jeito das etiquetas. */
export function CollaboratorPicker({ members, value, onChange, disabled }: { members: { id: string; name: string }[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const [q, setQ] = React.useState("");
  const id = React.useId();
  const term = norm(q.trim());
  const shown = members.filter((m) => value.includes(m.id) || norm(m.name).includes(term));

  return (
    <fieldset disabled={disabled}>
      <legend className="text-xs text-muted">Colaboradores</legend>
      <label htmlFor={id} className="sr-only">Buscar colaborador</label>
      <Input id={id} type="search" value={q} placeholder="Buscar colaborador" className="mt-1" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
      <div className="mt-2 flex max-h-40 flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto">
        {shown.map((m) => (
          <label key={m.id} className="inline-flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={value.includes(m.id)} onChange={(e) => onChange(e.target.checked ? [...value, m.id] : value.filter((x) => x !== m.id))} />
            {m.name}
          </label>
        ))}
      </div>
      {term && !members.some((m) => norm(m.name).includes(term)) ? <p role="status" className="mt-1 text-xs text-muted">Ninguém com esse nome.</p> : null}
    </fieldset>
  );
}

export type ChecklistDraft = { title: string; items: string[]; next: string };
export const EMPTY_CHECKLIST: ChecklistDraft = { title: "", items: [], next: "" };

/** O item digitado e ainda não adicionado também vale: ninguém perde o que escreveu ao clicar em "Criar tarefa". */
export function checklistFromDraft(d: ChecklistDraft) {
  const items = [...d.items, d.next].map((s) => s.trim()).filter(Boolean);
  return items.length ? { title: d.title.trim() || "Checklist", items } : undefined;
}

export function ChecklistBuilder({ value, onChange, disabled }: { value: ChecklistDraft; onChange: (d: ChecklistDraft) => void; disabled?: boolean }) {
  const id = React.useId();
  const full = value.items.length >= 30;
  const add = () => {
    const item = value.next.trim();
    if (item && !full) onChange({ ...value, items: [...value.items, item], next: "" });
  };

  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="text-xs text-muted">Checklist</legend>
      <label htmlFor={`${id}-title`} className="sr-only">Título do checklist</label>
      <Input id={`${id}-title`} value={value.title} maxLength={100} placeholder="Título do checklist (opcional)" className="mt-1" onChange={(e) => onChange({ ...value, title: e.target.value })} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
      {value.items.length ? (
        <ul className="space-y-1">
          {value.items.map((item, i) => (
            <li key={i} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 break-words">{item}</span>
              <Button size="sm" variant="ghost" aria-label={`Remover item ${item}`} onClick={() => onChange({ ...value, items: value.items.filter((_, x) => x !== i) })}>Remover</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex gap-2">
        <label htmlFor={`${id}-item`} className="sr-only">Novo item do checklist</label>
        <Input
          id={`${id}-item`}
          value={value.next}
          maxLength={500}
          disabled={full}
          placeholder={full ? "Limite de 30 itens" : "Novo item (Enter adiciona)"}
          onChange={(e) => onChange({ ...value, next: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <Button variant="secondary" onClick={add} disabled={full || !value.next.trim()}>Adicionar item</Button>
      </div>
    </fieldset>
  );
}
