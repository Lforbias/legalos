"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { blockedAction } from "./workbench-actions";

/** Bloquear/desbloquear o contato: pede o motivo e só age no botão de confirmação. */
export function BlockContact({ conversationId, blocked, onMsg }: { conversationId: string; blocked: boolean; onMsg: (m: { tone: "error" | "success"; text: string }) => void }) {
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pending, start] = React.useTransition();
  const router = useRouter();
  const close = () => { setOpen(false); setReason(""); };
  const submit = () => start(async () => {
    try {
      const r = await blockedAction(conversationId, !blocked, reason.trim());
      if (!r.ok) return onMsg({ tone: "error", text: r.message ?? "Não foi possível concluir." });
      close();
      onMsg({ tone: "success", text: blocked ? "Contato desbloqueado." : "Contato bloqueado." });
      router.refresh();
    } catch {
      onMsg({ tone: "error", text: "Falha de comunicação. Confira a situação do contato antes de repetir." });
    }
  });
  if (!open) return <Button size="sm" variant="secondary" data-testid="wa-block" onClick={() => setOpen(true)}>{blocked ? "Desbloquear contato" : "Bloquear contato"}</Button>;
  return (
    <form className="space-y-2 rounded-md border border-border p-2" data-testid="wa-block-form" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 3) submit(); }}>
      <p className="text-xs text-muted">
        {blocked
          ? "Ao desbloquear, a equipe volta a poder enviar e as novas mensagens voltam a contar."
          : "Nada mais é enviado a este contato, e o que ele mandar fica guardado sem reabrir nem avisar. O bloqueio vale só na LegalOS, não no WhatsApp."}
      </p>
      <Input aria-label="Motivo" placeholder="Motivo (obrigatório)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className="h-9 text-sm" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={pending} disabled={reason.trim().length < 3}>{blocked ? "Confirmar desbloqueio" : "Confirmar bloqueio"}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={close}>Cancelar</Button>
      </div>
    </form>
  );
}
