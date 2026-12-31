"use client";

import * as React from "react";
import { knownIssuesAction } from "@/modules/platform/wave7-actions";

/** “Já sabemos disso”: evita reporte repetido. Se não carregar, o formulário segue normal. */
export function KnownIssues() {
  const [items, setItems] = React.useState<{ id: string; title: string; note: string }[]>([]);
  React.useEffect(() => {
    let alive = true;
    knownIssuesAction().then((r) => { if (alive && r.ok) setItems(r.data ?? []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!items.length) return null;
  return (
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer">Já sabemos de {items.length} {items.length === 1 ? "problema" : "problemas"}. Veja antes de enviar.</summary>
      <ul className="mt-2 space-y-1">
        {items.map((i) => <li key={i.id}>{i.title}{i.note ? <span className="block text-xs text-muted">{i.note}</span> : null}</li>)}
      </ul>
    </details>
  );
}
