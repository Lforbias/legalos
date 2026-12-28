"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { SIGNATURE_REMIND_OPTIONS } from "@/lib/signatures/elapsed";
import { CasePicker } from "@/modules/cases/case-picker";
import { ClientPicker } from "@/modules/clients/client-picker";
import { useRun } from "@/modules/kanban/use-run";
import { connectAssinaAiAction, disconnectAssinaAiAction } from "./actions";
import { SIGNATURE_KINDS, SIGNATURE_KIND_LABEL } from "./schemas";

export type AssinaAiStatusView = { connected: boolean; keyHint: string | null; planName: string | null; lastStatus: string | null; lastMessage: string | null; lastEventLabel: string | null; webhookActive: boolean };

/** Conexão do escritório com o Assina AI: cola a chave de API, o LegalOS confere e cadastra o aviso automático. */
export function AssinaAiConnect({ status, canManage }: { status: AssinaAiStatusView; canManage: boolean }) {
  const run = useRun();
  const [key, setKey] = React.useState("");
  return (
    <div data-testid="assinaai-connect">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={status.connected ? (status.lastStatus === "OK" ? "success" : "warning") : "neutral"}>{status.connected ? (status.lastStatus === "ERROR" ? "Chave com problema" : "Conectado") : "Não conectado"}</Badge>
        {status.connected ? <span className="text-xs text-muted">Chave {status.keyHint}{status.planName ? ` · plano ${status.planName}` : ""}{status.webhookActive ? " · aviso automático ligado" : " · sem aviso automático"}{status.lastEventLabel ? ` · último aviso ${status.lastEventLabel}` : ""}</span> : null}
      </div>
      {status.lastMessage ? <p className="mt-1 text-xs text-muted">{status.lastMessage}</p> : null}
      {run.error ? <div className="mt-2"><Alert tone="error">{run.error}</Alert></div> : null}
      {run.done ? <div className="mt-2"><Alert tone="success">{run.done}</Alert></div> : null}
      {canManage ? (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); run.run(() => connectAssinaAiAction(key), "Assina AI conectado.", () => setKey("")); }}>
          <Field label={status.connected ? "Trocar a chave de API" : "Chave de API do Assina AI"} htmlFor="assinaai-key" hint="No Assina AI: Configurações → Integrações → API Keys. A chave fica guardada cifrada.">
            <Input id="assinaai-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk_live_…" maxLength={200} />
          </Field>
          <Button type="submit" size="sm" loading={run.pending} disabled={!key.trim()}>{status.connected ? "Atualizar chave" : "Conectar"}</Button>
          {status.connected ? <Button type="button" size="sm" variant="ghost" loading={run.pending} onClick={() => run.run(() => disconnectAssinaAiAction(), "Assina AI desconectado.")}>Desconectar</Button> : null}
        </form>
      ) : !status.connected ? <p className="mt-2 text-xs text-muted">Peça a quem administra o escritório para conectar o Assina AI.</p> : null}
    </div>
  );
}

/** Envia o PDF para assinatura direto pelo Assina AI e registra o pedido no LegalOS. */
export function AssinaAiSendForm({ clientId, caseId, clientLabel, caseLabel, defaultSigner }: { clientId?: string; caseId?: string; clientLabel?: string; caseLabel?: string; defaultSigner?: string }) {
  const router = useRouter();
  const [v, setV] = React.useState({ title: "", kind: "PROCURACAO", signerName: defaultSigner ?? "", channel: "EMAIL", signerEmail: "", signerPhone: "", remindAfterHours: "72", deadline: "", message: "" });
  const [client, setClient] = React.useState({ id: clientId ?? "", label: clientLabel ?? "" });
  const [kase, setKase] = React.useState({ id: caseId ?? "", label: caseLabel ?? "" });
  const [file, setFile] = React.useState<File | null>(null);
  const [state, setState] = React.useState<{ pending: boolean; error: string | null; done: string | null }>({ pending: false, error: null, done: null });
  const fileRef = React.useRef<HTMLInputElement>(null);
  const fixed = Boolean(clientId || caseId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return setState({ pending: false, error: "Escolha o PDF a assinar.", done: null });
    setState({ pending: true, error: null, done: null });
    const fd = new FormData();
    fd.set("file", file);
    for (const [k, val] of Object.entries({ ...v, clientId: client.id, caseId: kase.id })) fd.set(k, val);
    try {
      const res = await fetch("/api/assinaturas/enviar", { method: "POST", body: fd });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) return setState({ pending: false, error: body.error ?? "Não foi possível enviar.", done: null });
      setState({ pending: false, error: null, done: "Enviado pelo Assina AI. O signatário já recebeu o link; você acompanha na lista." });
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      setV((x) => ({ ...x, title: "", message: "" }));
      router.refresh();
    } catch {
      setState({ pending: false, error: "Sem conexão com o servidor. Tente de novo.", done: null });
    }
  };

  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit} data-testid="assinaai-send-form">
      <div className="sm:col-span-2">{state.error ? <Alert tone="error">{state.error}</Alert> : null}{state.done ? <Alert tone="success">{state.done}</Alert> : null}</div>
      <Field label="PDF para assinar (até 8 MB)" htmlFor="aa-file"><input id="aa-file" ref={fileRef} type="file" accept="application/pdf,.pdf" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      <Field label="Nome do documento" htmlFor="aa-title"><Input id="aa-title" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} maxLength={200} placeholder="Ex.: Procuração ad judicia — Maria" /></Field>
      <Field label="Tipo" htmlFor="aa-kind">
        <Select id="aa-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
          {SIGNATURE_KINDS.map((k) => <option key={k} value={k}>{SIGNATURE_KIND_LABEL[k]}</option>)}
        </Select>
      </Field>
      <Field label="Quem vai assinar" htmlFor="aa-signer"><Input id="aa-signer" value={v.signerName} onChange={(e) => setV({ ...v, signerName: e.target.value })} maxLength={200} /></Field>
      {!fixed ? (
        <>
          <Field label="Cliente" htmlFor="aa-client"><ClientPicker id="aa-client" value={client.id} label={client.label} onChange={(id, label) => setClient({ id, label })} /></Field>
          <Field label="Processo (opcional)" htmlFor="aa-case"><CasePicker id="aa-case" value={kase.id} label={kase.label} clientId={client.id || null} onChange={(id, label) => setKase({ id, label })} /></Field>
        </>
      ) : null}
      <Field label="Enviar o link por" htmlFor="aa-channel">
        <Select id="aa-channel" value={v.channel} onChange={(e) => setV({ ...v, channel: e.target.value })}>
          <option value="EMAIL">E-mail</option>
          <option value="WHATSAPP">WhatsApp (consome crédito do Assina AI)</option>
        </Select>
      </Field>
      {v.channel === "EMAIL"
        ? <Field label="E-mail de quem vai assinar" htmlFor="aa-email"><Input id="aa-email" type="email" value={v.signerEmail} onChange={(e) => setV({ ...v, signerEmail: e.target.value })} maxLength={254} /></Field>
        : <Field label="Celular com DDD" htmlFor="aa-phone"><Input id="aa-phone" value={v.signerPhone} onChange={(e) => setV({ ...v, signerPhone: e.target.value })} maxLength={30} placeholder="11987654321" /></Field>}
      <Field label="Cobrar se não assinar em" htmlFor="aa-remind">
        <Select id="aa-remind" value={v.remindAfterHours} onChange={(e) => setV({ ...v, remindAfterHours: e.target.value })}>
          {SIGNATURE_REMIND_OPTIONS.map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}
        </Select>
      </Field>
      <Field label="Prazo final para assinar (opcional)" htmlFor="aa-deadline"><Input id="aa-deadline" type="date" value={v.deadline} onChange={(e) => setV({ ...v, deadline: e.target.value })} /></Field>
      <div className="sm:col-span-2"><Field label="Mensagem no convite (opcional)" htmlFor="aa-msg"><Textarea id="aa-msg" rows={2} value={v.message} onChange={(e) => setV({ ...v, message: e.target.value })} maxLength={500} /></Field></div>
      <div className="sm:col-span-2"><Button type="submit" loading={state.pending}>Enviar para assinatura pelo Assina AI</Button><p className="mt-1 text-xs text-muted">Cada envio consome 1 documento do plano do Assina AI e sai na hora.</p></div>
    </form>
  );
}
