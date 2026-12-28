"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import type { ActionState } from "@/lib/validation/common";
import { safeAction } from "@/lib/safe-action";

export function useRun() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const run = <T,>(fn: () => Promise<ActionState<T>>, after?: (data: T | undefined) => void, okMsg?: string | ((data: T | undefined) => string)) => {
    setError(null);
    setOk(null);
    start(async () => {
      try {
      const r = await safeAction(fn);
      if (!r.ok) setError(Object.values(r.fieldErrors ?? {})[0]?.[0] ?? r.message ?? "Não foi possível concluir.");
      else {
        if (okMsg) setOk(typeof okMsg === "function" ? okMsg(r.data) : okMsg);
        after?.(r.data);
      }
      if (!r.offline) router.refresh();
      } catch { setError("Não foi possível concluir. Confira sua conexão e tente novamente."); }
    });
  };
  return { run, pending, error, ok };
}
