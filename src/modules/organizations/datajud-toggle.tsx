"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { testDatajudAction, setDatajudEnabledAction } from "@/modules/cases/datajud-actions";

export function DatajudToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-2">
      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button
        variant={enabled ? "secondary" : "primary"}
        loading={pending}
        onClick={() =>
          start(async () => {
            const r = await setDatajudEnabledAction(!enabled);
            if (!r.ok) setError(r.message ?? "Não foi possível alterar.");
            else {
              setError(null);
              router.refresh();
            }
          })
        }
      >
        {enabled ? "Desligar DataJud neste escritório" : "Ligar DataJud neste escritório"}
      </Button>
    </div>
  );
}

/** A chave do DataJud é a pública do CNJ, a mesma para todos os escritórios: aqui só se testa a conexão. */
export function DatajudTest() {
  const router = useRouter();
  const [message, setMessage] = React.useState("");
  const [ok, setOk] = React.useState(false);
  const [pending, start] = React.useTransition();
  return <div className="space-y-2">
    <Button type="button" variant="secondary" loading={pending} onClick={() => start(async () => {
      const r = await testDatajudAction(); setOk(r.ok); setMessage(r.ok ? "Conexão DataJud validada: autenticação aceita pelo CNJ." : r.message ?? "Falha no teste."); router.refresh();
    })}>Testar DataJud</Button>
    <p className="text-xs text-muted">A chave pública do CNJ já vem configurada para todos os escritórios; não é preciso cadastrar nada.</p>
    {message ? <Alert tone={ok ? "success" : "error"}>{message}</Alert> : null}
  </div>;
}
