"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/form";
import { saveAntiFraudAction } from "./antifraud-actions";

export type AntiFraudView = {
  verifyEnabled: boolean; autoReply: boolean; warnOnCharges: boolean; warningText: string; pixKeys: string[]; phones: string[];
  automatic: { pixKeys: string[]; phones: string[] }; canEditChannels: boolean;
  checks: { id: string; known: boolean; items: string[]; replied: boolean; createdAt: string; conversationId: string }[];
  replies: { unknown: string; known: string; warning: string };
};

const fmt = (iso: string) => new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

export function AntiFraudPanel({ view }: { view: AntiFraudView }) {
  const router = useRouter();
  const [v, setV] = React.useState({ verifyEnabled: view.verifyEnabled, autoReply: view.autoReply, warnOnCharges: view.warnOnCharges, warningText: view.warningText, pixKeys: view.pixKeys.join("\n"), phones: view.phones.join("\n") });
  const [msg, setMsg] = React.useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [pending, start] = React.useTransition();
  const save = () => start(async () => {
    const r = await saveAntiFraudAction({ ...v, pixKeys: v.pixKeys.split("\n"), phones: v.phones.split("\n") });
    setMsg(r.ok ? { tone: "success", text: "Salvo." } : { tone: "error", text: (r.fieldErrors ? Object.values(r.fieldErrors).flat().filter(Boolean).join(" ") : "") || r.message || "Não foi possível salvar." });
    router.refresh();
  });
  const check = (key: "verifyEnabled" | "autoReply" | "warnOnCharges", label: string, disabled = false) => (
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={v[key] && !disabled} disabled={disabled} onChange={(e) => setV({ ...v, [key]: e.target.checked })} /> <span>{label}</span></label>
  );
  return (
    <div className="space-y-4" data-testid="antifraud-panel">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      <Alert tone="info">O cliente encaminha para o número do escritório a chave Pix, o Copia e Cola ou o telefone que recebeu, e o sistema compara com os canais oficiais. A conferência não garante que um pagamento é seguro: o nome de quem recebe precisa ser conferido no banco.</Alert>
      {check("verifyEnabled", "Conferir as mensagens e avisar a equipe")}
      {check("autoReply", "Responder sozinho ao cliente", !v.verifyEnabled)}
      {v.verifyEnabled && v.autoReply ? (
        <div className="space-y-1 rounded-md border border-border p-3 text-xs text-muted">
          <p><strong>Se não reconhecer:</strong> {view.replies.unknown}</p>
          <p><strong>Se reconhecer:</strong> {view.replies.known}</p>
        </div>
      ) : null}
      {check("warnOnCharges", "Colocar o aviso contra golpe nas cobranças enviadas pelo WhatsApp (não entra nos modelos da Meta)")}
      <Field label="Texto do aviso (em branco usa o padrão)" htmlFor="af-warning"><Textarea id="af-warning" rows={3} maxLength={500} placeholder={view.replies.warning} value={v.warningText} onChange={(e) => setV({ ...v, warningText: e.target.value })} /></Field>
      <div className="text-xs text-muted">
        <p>Já reconhecidos automaticamente — telefones conectados: {view.automatic.phones.join(", ") || "nenhum"}; chave do Pix Itaú: {view.automatic.pixKeys.join(", ") || "nenhuma"}; e os Copia e Cola das cobranças em aberto geradas aqui.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Outras chaves Pix do escritório (uma por linha)" htmlFor="af-keys"><Textarea id="af-keys" rows={4} readOnly={!view.canEditChannels} value={v.pixKeys} onChange={(e) => setV({ ...v, pixKeys: e.target.value })} /></Field>
        <Field label="Outros telefones oficiais, com DDD (um por linha)" htmlFor="af-phones"><Textarea id="af-phones" rows={4} readOnly={!view.canEditChannels} value={v.phones} onChange={(e) => setV({ ...v, phones: e.target.value })} /></Field>
      </div>
      {!view.canEditChannels ? <p className="text-xs text-muted">Só quem administra o financeiro muda as chaves e telefones oficiais.</p> : null}
      <Button loading={pending} onClick={save}>Salvar</Button>
      {view.checks.length ? (
        <div className="space-y-1 text-sm">
          <div className="text-xs font-medium">Últimas conferências</div>
          <ul className="divide-y divide-border rounded-md border border-border">
            {view.checks.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
                <span className="flex flex-wrap items-center gap-2"><Badge tone={c.known ? "success" : "warning"}>{c.known ? "Reconhecido" : "Não reconhecido"}</Badge><span className="text-xs">{c.items.join("; ")}</span></span>
                <Link className="shrink-0 text-xs underline" href={`/atendimento?c=${c.conversationId}`}>{fmt(c.createdAt)} · {c.replied ? "respondido" : "sem resposta automática"}</Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
