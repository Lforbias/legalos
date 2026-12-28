"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { openPortalSignatureAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

/** Botão "Assinar": pede o link ao servidor só agora (sem token na lista) e leva o cliente à página de assinatura. */
export function SignNowButton({ requestId, title, disabled }: { requestId: string; title: string; disabled?: boolean }) {
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        loading={pending}
        disabled={disabled}
        aria-label={`Assinar ${title}`}
        data-testid="portal-sign-button"
        onClick={() => {
          setError(null);
          start(async () => {
            const r = await safeAction(() => openPortalSignatureAction(requestId));
            if (r.ok && r.data) window.location.assign(r.data.url);
            else setError(r.message ?? "Não foi possível abrir a assinatura.");
          });
        }}
      >
        Assinar
      </Button>
      {error ? <Alert tone="error">{error}</Alert> : null}
    </div>
  );
}
