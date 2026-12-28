"use client";

import { X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { QuickClientDialog } from "./quick-client-dialog";
import { Input } from "@/components/ui/form";
import { formatDocument } from "@/lib/validation/br-documents";

type Item = { id: string; name: string; type: "PERSON" | "COMPANY"; document: string | null };

/** Seletor com busca de clientes do escritório (autocompletar via /api/clients/search). */
export function ClientPicker({
  id,
  value,
  label,
  onChange,
  disabled,
  invalid,
}: {
  id: string;
  value: string;
  label: string;
  onChange: (id: string, label: string) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [q, setQ] = React.useState("");
  // a lista guarda o termo que a gerou: Enter não pode escolher um resultado de outra busca
  const [found, setFound] = React.useState<{ term: string | null; items: Item[] }>({ term: null, items: [] });
  const [active, setActive] = React.useState(0);
  const items = found.items;
  const [open, setOpen] = React.useState(false);
  const [creating, setCreating] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  const search = React.useCallback(async (term: string, signal?: AbortSignal) => {
    try {
      const res = await fetch(`/api/clients/search?q=${encodeURIComponent(term)}`, { signal });
      if (!res.ok) throw new Error(String(res.status));
      setFound({ term, items: ((await res.json()) as { items: Item[] }).items });
      setActive(0);
      setFailed(false);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setFailed(true);
    }
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => void search(q, ctrl.signal), 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, open, search]);

  React.useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const fresh = !failed && found.term === q;
  const pick = (c: Item) => {
    onChange(c.id, c.name);
    setOpen(false);
    setQ("");
  };

  if (value) {
    return (
      <div className="flex h-9 items-center justify-between rounded-md border border-border bg-surface-2 px-3 text-sm">
        <span className="truncate">{label}</span>
        {!disabled ? (
          <button type="button" aria-label="Remover cliente selecionado" onClick={() => onChange("", "")} className="ml-2 cursor-pointer text-muted hover:text-fg">
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>
    );
  }
  // nome só digitado não é cliente escolhido
  const unpicked = !open && creating === null && q.trim() !== "";
  return (
    <div
      ref={ref}
      className="relative"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <Input
        id={id}
        value={q}
        disabled={disabled}
        aria-invalid={invalid}
        autoComplete="off"
        placeholder="Buscar cliente pelo nome…"
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            // Enter na busca nunca salva o formulário: só escolhe o nome marcado
            e.preventDefault();
            const c = open && fresh && (q.trim() || active > 0) ? items[active] : undefined;
            if (c) pick(c);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) return setOpen(true);
            if (!items.length) return;
            const next = (active + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
            setActive(next);
            document.getElementById(`${id}-opcao-${next}`)?.scrollIntoView({ block: "nearest" });
          } else if (e.key === "Escape" && open) {
            // fecha só a lista, não a janela que estiver em volta
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
      />
      {unpicked ? (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-warning">
          <span>Cliente não escolhido.</span>
          <button type="button" className="cursor-pointer font-medium underline" onClick={() => { setOpen(true); document.getElementById(id)?.focus(); }}>Escolher da lista</button>
          {/* em outra aba, para não perder o que já foi preenchido aqui */}
          <Link href={`/clientes/novo?nome=${encodeURIComponent(q.trim())}`} target="_blank" prefetch={false} className="font-medium underline">Cadastrar este nome</Link>
        </div>
      ) : null}
      {open ? (
        <div className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto rounded-md border border-border bg-surface p-1 shadow-xl shadow-black/30">
          {failed ? <p className="px-2.5 py-2 text-sm text-muted">Não foi possível buscar agora.</p> : null}
          {!failed && items.length === 0 ? <p className="px-2.5 py-2 text-sm text-muted">{fresh ? "Nenhum cliente encontrado." : "Buscando…"}</p> : null}
          {items.map((c, i) => (
            <button
              key={c.id}
              id={`${id}-opcao-${i}`}
              type="button"
              aria-current={i === active ? "true" : undefined}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(c)}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-surface-2 ${i === active ? "bg-surface-2" : ""}`}
            >
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 text-xs text-muted">{c.document ? formatDocument(c.type, c.document) : c.type === "PERSON" ? "PF" : "PJ"}</span>
            </button>
          ))}
          {fresh && q.trim().length >= 2 ? (
            <button type="button" className="w-full cursor-pointer rounded-md px-2.5 py-1.5 text-left text-sm font-medium text-primary-text hover:bg-surface-2" onClick={() => { setCreating(q.trim()); setOpen(false); }}>+ Cadastrar “{q.trim()}”</button>
          ) : null}
        </div>
      ) : null}
      {creating !== null ? <QuickClientDialog initialName={creating} onClose={() => setCreating(null)} onCreated={(c) => { setCreating(null); onChange(c.id, c.name); setQ(""); }} /> : null}
    </div>
  );
}
