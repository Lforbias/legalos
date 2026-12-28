"use client";

import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

/**
 * Barra de "carregando" no topo entre o clique num link interno e a chegada da tela.
 * Vale para as listas cujas rotas filhas usam notFound() e por isso não podem ter loading.tsx (ver page-loading.tsx).
 */
export function NavigationProgress() {
  return (
    <React.Suspense fallback={null}>
      <Bar />
    </React.Suspense>
  );
}

function Bar() {
  const key = `${usePathname()}?${useSearchParams()}`;
  const [from, setFrom] = React.useState<string | null>(null);
  if (from !== null && from !== key) setFrom(null); // chegou: some

  React.useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname.startsWith("/api/")) return;
      const here = `${window.location.pathname}?${new URLSearchParams(window.location.search)}`;
      if (`${url.pathname}?${url.searchParams}` !== here) setFrom(here);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // trava de segurança: se a navegação for cancelada, a barra não fica presa
  React.useEffect(() => {
    if (from === null) return;
    const t = window.setTimeout(() => setFrom(null), 15000);
    return () => window.clearTimeout(t);
  }, [from]);

  if (from !== key) return null;
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-1 overflow-hidden bg-primary/20">
      <span className="sr-only">Carregando…</span>
      <div className="h-full w-full animate-pulse bg-primary" />
    </div>
  );
}
