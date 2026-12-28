"use client";

import { useEffect } from "react";

/** Guarda só os identificadores das últimas pastas abertas neste navegador; os nomes vêm do servidor, com permissão. */
export function RememberFolder({ id }: { id: string }) {
  useEffect(() => {
    const old = document.cookie.match(/(?:^|; )desk_recent=([^;]*)/)?.[1]?.split(".") ?? [];
    const ids = [id, ...old.filter((x) => x && x !== id)].slice(0, 6);
    document.cookie = `desk_recent=${ids.join(".")}; path=/area-de-trabalho; max-age=2592000; samesite=lax`;
  }, [id]);
  return null;
}
