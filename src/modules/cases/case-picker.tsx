"use client";

import { X } from "lucide-react";
import * as React from "react";
import { Input } from "@/components/ui/form";

type Client = { id: string; name: string };
type Item = { id: string; title: string; number: string | null; client?: Client | null };
const labelOf = (c: Item) => (c.number ? `${c.title} (${c.number})` : c.title);

/**
 * Seletor com busca de processos (via /api/cases/search). Com `clientId`, mostra só os processos em que o cliente
 * é parte, já ao abrir; sem cliente, busca em todos pelo título ou número.
 */
export function CasePicker({
  id,
  value,
  label,
  clientId,
  onChange,
  disabled,
  invalid,
}: {
  id: string;
  value: string;
  label: string;
  clientId?: string | null;
  onChange: (id: string, label: string, client?: Client | null) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [q, setQ] = React.useState("");
  const [items, setItems] = React.useState<Item[] | null>(null);
  const [open, setOpen] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const p = new URLSearchParams({ q });
        if (clientId) p.set("cliente", clientId);
        const res = await fetch(`/api/cases/search?${p}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        setItems(((await res.json()) as { items: Item[] }).items);
        setFailed(false);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setFailed(true);
      }
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, open, clientId]);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  if (value) {
    return (
      <div className="flex h-9 items-center justify-between rounded-md border border-border bg-surface-2 px-3 text-sm">
        <span className="min-w-0 truncate">{label || "Processo selecionado"}</span>
        {!disabled ? (
          <button type="button" aria-label="Remover processo selecionado" onClick={() => onChange("", "")} className="ml-2 cursor-pointer text-muted hover:text-fg">
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>
    );
  }
  const empty = clientId ? (q ? "Nenhum processo deste cliente com esse nome ou número." : "Este cliente não é parte de nenhum processo.") : "Nenhum processo encontrado.";
  return (
    <div ref={ref} className="relative">
      <Input
        id={id}
        value={q}
        disabled={disabled}
        aria-invalid={invalid}
        autoComplete="off"
        placeholder={clientId ? "Processos do cliente — buscar pelo nome ou número…" : "Buscar processo pelo nome ou número…"}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
      />
      {open ? (
        <div role="listbox" aria-label="Processos" className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-surface p-1 shadow-xl shadow-black/30">
          {failed ? <p className="px-2.5 py-2 text-sm text-muted">Não foi possível buscar agora.</p> : null}
          {!failed && items === null ? <p className="px-2.5 py-2 text-sm text-muted">Buscando…</p> : null}
          {!failed && items?.length === 0 ? <p className="px-2.5 py-2 text-sm text-muted">{empty}</p> : null}
          {(items ?? []).map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onChange(c.id, labelOf(c), c.client);
                setOpen(false);
                setQ("");
              }}
              className="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2"
            >
              <span className="truncate">{c.title}</span>
              {c.number ? <span className="text-xs text-muted">{c.number}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
