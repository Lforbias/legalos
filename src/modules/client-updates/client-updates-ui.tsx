"use client";

import * as React from "react";
import Link from "next/link";
import { Send, X } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { dismissClientUpdateAction, sendClientUpdateAction } from "./actions";

export type PendingUpdate = { id: string; text: string; case: { id: string; number: string | null; title: string }; client: { id: string; name: string; hasPhone: boolean }; movement: { title: string; occurredAt: string; plain: string | null } | null };

export function ClientUpdateCard({ item, canSend }: { item: PendingUpdate; canSend: boolean }) {
  const [text, setText] = React.useState(item.text);
  const [pending, start] = React.useTransition();
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [gone, setGone] = React.useState(false);
  if (gone && msg?.tone === "success") return <Alert tone="success">{msg.text}</Alert>;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm" data-testid="client-update">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div><span className="font-medium">{item.client.name}</span> · <Link className="text-primary-text hover:underline" href={`/processos/${item.case.id}`}>{item.case.number ?? item.case.title}</Link></div>
        {item.movement ? <span className="text-xs text-muted">Movimentação: {item.movement.title}</span> : null}
      </div>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} aria-label={`Mensagem para ${item.client.name}`} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={pending} disabled={!canSend || !item.client.hasPhone} onClick={() => start(async () => {
          const r = await sendClientUpdateAction(item.id, text);
          if (!r.ok) setMsg({ tone: "error", text: r.message ?? "Não foi possível enviar." });
          else { setMsg({ tone: "success", text: `Mensagem para ${item.client.name} ${r.data?.status === "FAILED" ? `não saiu: ${r.data.error ?? "falha no WhatsApp"}` : "enviada pelo WhatsApp."}` }); if (r.data?.status !== "FAILED") setGone(true); }
        })}><Send className="h-4 w-4" aria-hidden />Enviar pelo WhatsApp</Button>
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => { const r = await dismissClientUpdateAction(item.id); if (r.ok) { setGone(true); setMsg({ tone: "success", text: "Dispensada." }); } else setMsg({ tone: "error", text: r.message ?? "Erro." }); })}><X className="h-4 w-4" aria-hidden />Dispensar</Button>
        {!item.client.hasPhone ? <span className="text-xs text-warning">Cliente sem telefone cadastrado.</span> : null}
        {!canSend ? <span className="text-xs text-muted">Seu perfil não envia WhatsApp.</span> : null}
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}
