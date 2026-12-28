"use client";

import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";
import { EMPTY_MEMORY, rememberUrl, type NavMemory } from "@/lib/navigation/back-origin";

const KEY = "lo-nav-memory";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: NavMemory } = { raw: null, value: EMPTY_MEMORY };

function read(): NavMemory {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (raw !== cache.raw) cache = { raw, value: raw ? (JSON.parse(raw) as NavMemory) : EMPTY_MEMORY };
  } catch {
    // armazenamento bloqueado: fica o link de voltar padrão
  }
  return cache.value;
}

/** Anota o caminho percorrido nesta aba. Vai uma vez em cada moldura (sistema e pastas dos clientes). */
export function NavigationMemory() {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  React.useEffect(() => {
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify(rememberUrl(read(), query ? `${pathname}?${query}` : pathname)));
    } catch {
      return;
    }
    listeners.forEach((notify) => notify());
  }, [pathname, query]);
  return null;
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

export function useNavMemory(): NavMemory {
  return React.useSyncExternalStore(subscribe, read, () => EMPTY_MEMORY);
}
