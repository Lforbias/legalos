"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { markAllNotificationsReadAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

export function MarkAllReadButton() {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div>
    <Button
      variant="secondary"
      loading={pending}
      onClick={() =>
        start(async () => {
          setError(null);
          const res = await safeAction(() => markAllNotificationsReadAction(), "Falha de conexão: não foi possível marcar como lidas. Tente de novo.");
          if (!res.ok) setError(res.message ?? "Não foi possível marcar como lidas.");
          if (!res.offline) router.refresh();
        })
      }
    >
      Marcar todas como lidas
    </Button>
    {error ? <p role="alert" className="mt-1 max-w-xs text-xs text-danger">{error}</p> : null}
    </div>
  );
}
