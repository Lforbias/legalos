"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { renameDepartmentAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

/** Todos os nomes numa lista, com um só botão: salva apenas os que mudaram. */
export function DepartmentNames({ rows }: { rows: { id: string; name: string; area: string }[] }) {
  const [values, setValues] = useState(() => Object.fromEntries(rows.map((d) => [d.id, d.name])));
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  return <form className="space-y-3 rounded-lg border border-border p-4" onSubmit={e => {
    e.preventDefault(); setError(undefined); setSaved(false);
    start(async () => {
      for (const d of rows) {
        const value = values[d.id] ?? d.name;
        if (value === d.name) continue;
        const res = await safeAction(() => renameDepartmentAction(d.id, value));
        if (!res.ok) { setError(`${d.area}: ${res.message}`); router.refresh(); return; }
      }
      setSaved(true);
      router.refresh();
    });
  }}>
    {rows.map((d) => <div key={d.id} className="grid gap-1 sm:grid-cols-[12rem_1fr] sm:items-center">
      <label htmlFor={`dep-${d.id}`} className="text-sm font-medium">Área: {d.area}</label>
      <Input id={`dep-${d.id}`} value={values[d.id] ?? d.name} onChange={e => { setSaved(false); setValues({ ...values, [d.id]: e.target.value }); }} required minLength={2} maxLength={80} disabled={pending} />
    </div>)}
    <div className="flex items-center gap-3"><Button type="submit" loading={pending}>Salvar</Button>{saved ? <p role="status" className="text-sm text-success">Salvo.</p> : null}</div>
    {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
  </form>;
}
