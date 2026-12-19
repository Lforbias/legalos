"use client";

import Link from "next/link";
import { Activity, ChevronRight, X } from "lucide-react";
import * as React from "react";
import type { OfficeActivityItem } from "@/server/services/office-activity.service";

const STORAGE_KEY = "legalos:atividades-escritorio";

function when(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `há ${h} h`;
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Coluna à direita, recolhível. Começa recolhida e só busca dados ao abrir (não pesa nas telas). */
export function OfficeActivityPanel() {
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState<OfficeActivityItem[]>([]);
  const [next, setNext] = React.useState<string | null>(null);
  const [state, setState] = React.useState<"idle" | "loading" | "error">("idle");
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    // restaura a preferência salva depois da hidratação
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (window.localStorage.getItem(STORAGE_KEY) === "open") setOpen(true);
  }, []);

  const load = React.useCallback(async (before?: string | null) => {
    setState("loading");
    try {
      const res = await fetch(`/api/atividades-escritorio${before ? `?before=${encodeURIComponent(before)}` : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { items: OfficeActivityItem[]; nextBefore: string | null };
      setItems((prev) => (before ? [...prev, ...data.items] : data.items));
      setNext(data.nextBefore);
      setLoaded(true);
      setState("idle");
    } catch {
      setState("error");
    }
  }, []);

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open && !loaded) void load();
  }, [open, loaded, load]);

  const toggle = (value: boolean) => {
    setOpen(value);
    window.localStorage.setItem(STORAGE_KEY, value ? "open" : "closed");
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => toggle(true)}
        aria-label="Abrir atividades do escritório"
        data-testid="office-activity-toggle"
        className="fixed right-0 top-1/2 z-30 hidden -translate-y-1/2 cursor-pointer items-center gap-1 rounded-l-lg border border-r-0 border-border bg-surface px-2 py-3 text-xs text-muted shadow-sm hover:bg-surface-2 lg:flex"
      >
        <Activity className="h-4 w-4" aria-hidden /> Atividades
      </button>
    );
  }

  return (
    <aside aria-label="Atividades do escritório" data-testid="office-activity-panel" className="hidden w-72 shrink-0 flex-col border-l border-border/80 bg-surface lg:flex">
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-border/80 px-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Activity className="h-4 w-4 text-primary-text" aria-hidden /> Atividades do escritório
        </h2>
        <button type="button" onClick={() => toggle(false)} aria-label="Recolher atividades do escritório" className="cursor-pointer rounded-md p-1.5 text-muted hover:bg-surface-2">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {state === "error" ? (
          <p className="p-4 text-sm text-muted" role="alert">
            Não foi possível carregar. <button type="button" className="underline" onClick={() => void load()}>Tentar de novo</button>
          </p>
        ) : loaded && items.length === 0 ? (
          <p className="p-4 text-sm text-muted">Nada aconteceu por aqui ainda.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {items.map((it) => (
              <li key={it.id} data-testid="office-activity-item">
                <Link href={it.href} className="block px-4 py-3 text-sm hover:bg-surface-2">
                  <span className="block text-[11px] text-muted">{when(it.at)}</span>
                  <span className="block">
                    <strong className="font-medium">{it.actorName ?? "Sistema"}</strong> {it.text}
                  </span>
                  <span className="flex items-center gap-1 truncate text-primary-text">
                    <span className="truncate">{it.subject}</span> <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {state === "loading" ? <p className="p-4 text-sm text-muted">Carregando…</p> : null}
        {next && state !== "loading" ? (
          <div className="p-3">
            <button type="button" onClick={() => void load(next)} className="w-full cursor-pointer rounded-md border border-border py-1.5 text-sm hover:bg-surface-2">
              Ver mais
            </button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
