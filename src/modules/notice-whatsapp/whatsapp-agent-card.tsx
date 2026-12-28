"use client";

import { AI_UNAVAILABLE } from "@/lib/ai/unavailable";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { setWhatsappAgentAction } from "./actions";

type View = { serverOn: boolean; officeOn: boolean; emergencyStop: boolean; hasAi: boolean; mine: boolean; phone: string | null; canManage: boolean; canUse: boolean };

/** Minha conta › Assistente no WhatsApp. */
export function WhatsappAgentCard({ view }: { view: View }) {
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, start] = React.useTransition();
  const toggle = (scope: "office" | "me", on: boolean) => start(async () => {
    const r = await setWhatsappAgentAction({ scope, on });
    setMsg(r.ok ? { tone: "success", text: on ? (scope === "me" ? "Pronto. Mande \"ajuda\" para o WhatsApp do escritório e comece a conversar." : "Liberado para o escritório.") : "Desligado." } : { tone: "error", text: r.message ?? "Não foi possível salvar." });
  });
  if (!view.serverOn) return <Alert tone="info">O assistente no WhatsApp ainda não está ativo neste servidor.</Alert>;
  return (
    <div className="space-y-3 text-sm" data-testid="whatsapp-agent-card">
      <p className="text-muted">Converse com o LegalOS pelo WhatsApp, por texto ou áudio, mandando mensagem para o número do escritório. Ele consulta tudo o que o seu perfil pode ver: processos, intimações, prazos, agenda, tarefas, clientes, financeiro, documentos, relatórios. Para criar ou alterar algo, ele prepara e mostra um código; só grava quando você responde <strong>SIM</strong> e o código.</p>
      {view.emergencyStop ? <Alert tone="error">A IA está em parada de emergência neste escritório.</Alert> : null}
      {!view.hasAi ? <Alert tone="warning">{AI_UNAVAILABLE}</Alert> : null}
      {view.canManage ? (
        <label className="flex items-center gap-2"><input type="checkbox" checked={view.officeOn} disabled={pending} onChange={(e) => toggle("office", e.target.checked)} />Liberar o assistente no WhatsApp para a equipe do escritório</label>
      ) : !view.officeOn ? <Alert tone="info">Quem administra o escritório precisa liberar o assistente no WhatsApp.</Alert> : null}
      {view.canUse ? (
        <label className="flex items-center gap-2"><input type="checkbox" checked={view.mine} disabled={pending || !view.officeOn || !view.phone} onChange={(e) => toggle("me", e.target.checked)} />Conversar com o assistente pelo meu celular{view.phone ? ` (${view.phone})` : " (cadastre o celular no cartão acima)"}</label>
      ) : <p className="text-muted">O seu perfil não usa a IA do escritório.</p>}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}
