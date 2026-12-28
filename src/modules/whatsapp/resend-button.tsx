"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { resendMessageAction } from "./actions";

/** Dois cliques: uma falha por tempo esgotado pode ter entregado a mensagem, então o reenvio pede confirmação. */
export function ResendButton({ messageId, carrier, onMsg }: { messageId: string; carrier: string; onMsg: (m: { tone: "error" | "success"; text: string }) => void }) {
  const [confirm, setConfirm] = React.useState(false);
  const [pending, start] = React.useTransition();
  const router = useRouter();
  const send = () => start(async () => {
    try {
      const r = await resendMessageAction(messageId);
      if (!r.ok) onMsg({ tone: "error", text: r.message ?? "Não foi possível reenviar." });
      else if (r.data?.status === "FAILED") onMsg({ tone: "error", text: `${carrier} não aceitou a mensagem: ${r.data.error ?? "sem detalhe"}` });
      else onMsg({ tone: "success", text: "Mensagem reenviada." });
    } catch {
      onMsg({ tone: "error", text: "Falha de comunicação. Confira na conversa se saiu antes de tentar de novo." });
    }
    setConfirm(false);
    router.refresh();
  });
  const link = "text-[12px] font-medium hover:underline disabled:opacity-60";
  if (!confirm) return <button type="button" className={`${link} mt-1 block text-[var(--wa-link)]`} data-testid="wa-resend" onClick={() => setConfirm(true)}>Reenviar</button>;
  return (
    <div className="mt-1 space-y-1" data-testid="wa-resend-confirm">
      <p className="text-[11px] text-muted">A mensagem pode ter chegado ao cliente mesmo com a falha. Reenviar pode duplicar.</p>
      <div className="flex gap-3">
        <button type="button" className={`${link} text-[var(--wa-link)]`} disabled={pending} onClick={send}>{pending ? "Reenviando…" : "Confirmar reenvio"}</button>
        <button type="button" className={`${link} text-muted`} disabled={pending} onClick={() => setConfirm(false)}>Cancelar</button>
      </div>
    </div>
  );
}
