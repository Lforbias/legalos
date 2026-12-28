"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { saveWhatsappNoticePrefsAction, sendWhatsappNoticeTestAction } from "./actions";

/** Minha conta › Publicações no WhatsApp: celular e liga/desliga. */
export function WhatsappNoticeCard({ initial }: { initial: { phone: string; enabled: boolean; officeConnected: boolean; provider: string | null } }) {
  const [phone, setPhone] = React.useState(initial.phone);
  const [enabled, setEnabled] = React.useState(initial.enabled);
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = React.useTransition();
  return (
    <div className="space-y-3 text-sm" data-testid="whatsapp-notice-card">
      <p className="text-muted">Quando chegar uma publicação ou intimação num processo seu, ela vem no seu WhatsApp com o resumo e a sugestão de prazo. Responda <strong>OK</strong> e o código para criar o prazo (validado, se o seu perfil pode validar), ou <strong>NÃO</strong> para tratar depois. Vai das 7h às 21h, pelo número do escritório.</p>
      {!initial.officeConnected ? <Alert tone="warning">O WhatsApp do escritório não está conectado. Peça a quem administra para conectar em WhatsApp › Configurações.</Alert> : initial.provider === "META" ? <Alert tone="info">O escritório usa a API oficial da Meta: as mensagens só chegam se você tiver falado com o número do escritório nas últimas 24 h. Com a conexão por QR-Code não há essa limitação.</Alert> : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1"><span className="text-xs text-muted">Seu celular (com DDD)</span><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(11) 98765-4321" inputMode="tel" className="w-56" /></label>
        <label className="flex items-center gap-2 pb-2"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />Receber e tratar publicações pelo WhatsApp</label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={pending} onClick={() => start(async () => {
          const r = await saveWhatsappNoticePrefsAction({ phone, enabled });
          setMsg(r.ok ? { tone: "success", text: enabled ? "Pronto: as publicações novas dos seus processos vão chegar no seu WhatsApp." : "Preferência salva." } : { tone: "error", text: r.message ?? "Não foi possível salvar." });
        })}>Salvar</Button>
        <Button size="sm" variant="secondary" disabled={!initial.officeConnected || !initial.phone} loading={pending} onClick={() => start(async () => {
          const r = await sendWhatsappNoticeTestAction();
          setMsg(r.ok ? { tone: "success", text: "Mensagem de teste enviada. Confira o seu WhatsApp." } : { tone: "error", text: r.message ?? "Não foi possível enviar." });
        })}>Enviar teste</Button>
      </div>
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}
