"use client";

import Link from "next/link";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { safeAction } from "@/lib/safe-action";
import { useRun } from "@/modules/kanban/use-run";
import { SendToClient, type SendTarget } from "@/modules/whatsapp/send-to-client";
import { chargeRequestAction, chatRequestsAction, createRequestAction, fileMessageAction, rejectMessageAction, reminderSettingsAction, reminderSwitchAction, requestItemAction, requestReminderAction } from "./request-actions";

export type RequestView = {
  id: string; title: string; remindEnabled: boolean; done: boolean; missing: number; info: string | null; charge: SendTarget | null;
  items: { pendingId: string; title: string; status: string; note: string | null; clientNote: string | null; files: number }[];
};
type Received = { messageId: string; name: string; at: string };
type Choice = { pendingId: string; label: string };

const ITEM_LABEL: Record<string, string> = { OPEN: "Falta", CLIENT_DONE: "Cliente enviou: conferir", DONE: "Recebido" };

/** Arquivos que chegaram pelo WhatsApp: a pessoa abre, diz qual documento é e guarda. */
function ReceivedList({ clientId, received, choices, canFile, canReview, after }: { clientId: string; received: Received[]; choices: Choice[]; canFile: boolean; canReview: boolean; after?: () => void }) {
  const { run, pending, error } = useRun();
  const [pick, setPick] = React.useState<Record<string, string>>({});
  const [partial, setPartial] = React.useState<Record<string, boolean>>({});
  if (!received.length || !choices.length) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">Recebidos no WhatsApp, ainda não guardados</h4>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <ul className="space-y-2">
        {received.map((m) => (
          <li key={m.messageId} className="space-y-1 rounded-lg border border-border p-2 text-sm">
            <a href={`/api/whatsapp/media/${m.messageId}`} target="_blank" rel="noopener" className="break-all font-medium text-primary-text underline">{m.name}</a>
            <span className="text-xs text-muted"> · {new Date(m.at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
            <Select aria-label={`Qual documento é ${m.name}`} value={pick[m.messageId] ?? ""} onChange={(e) => setPick({ ...pick, [m.messageId]: e.target.value })}>
              <option value="">Qual documento é este?</option>
              {choices.map((c) => <option key={c.pendingId} value={c.pendingId}>{c.label}</option>)}
            </Select>
            <div className="flex flex-wrap items-center gap-2">
              {canFile ? <Button size="sm" loading={pending} disabled={!pick[m.messageId]} onClick={() => run(() => fileMessageAction(clientId, { pendingId: pick[m.messageId], messageId: m.messageId, complete: !partial[m.messageId] }), undefined, after)}>Guardar na pasta</Button> : null}
              {canReview ? <Button size="sm" variant="ghost" loading={pending} disabled={!pick[m.messageId]} onClick={() => run(() => rejectMessageAction(clientId, { pendingId: pick[m.messageId], messageId: m.messageId }), undefined, after)}>Ilegível, cobrar de novo</Button> : null}
              {canFile ? <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={!!partial[m.messageId]} onChange={(e) => setPartial({ ...partial, [m.messageId]: e.target.checked })} />Ainda faltam páginas</label> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DocumentRequestsPanel({ clientId, requests, lists, cases, received, officeEnabled, perms }: {
  clientId: string;
  requests: RequestView[];
  lists: { id: string; title: string; items: string[] }[];
  cases: { id: string; title: string }[];
  received: Received[];
  officeEnabled: boolean;
  perms: { write: boolean; file: boolean; remind: boolean };
}) {
  const { run, pending, error } = useRun();
  const [title, setTitle] = React.useState("");
  const [items, setItems] = React.useState("");
  const [caseId, setCaseId] = React.useState("");
  const choices = requests.flatMap((r) => r.items.filter((i) => i.status !== "DONE").map((i) => ({ pendingId: i.pendingId, label: `${i.title} (${r.title})` })));
  return (
    <Card data-testid="document-requests" className="mb-4">
      <CardHeader title="Documentos pedidos ao cliente" description="A lista do que falta. O cliente também vê estes itens no portal e pode enviar por lá." />
      <CardBody className="space-y-4">
        {error ? <Alert tone="error">{error}</Alert> : null}
        {requests.length === 0 ? <p className="text-sm text-muted">Nenhum documento pedido.</p> : null}
        {requests.map((r) => (
          <section key={r.id} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{r.title}</h3>
              <Badge tone={r.done ? "success" : "warning"}>{r.done ? "Tudo recebido" : r.missing ? `Faltam ${r.missing}` : "Para conferir"}</Badge>
            </div>
            <ul className="divide-y divide-border">
              {r.items.map((i) => (
                <li key={i.pendingId} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
                  <span className={`min-w-0 break-words ${i.status === "DONE" ? "text-muted line-through" : ""}`}>
                    {i.title}
                    {i.note ? <span className="block text-xs text-muted">{i.note}</span> : null}
                    {i.clientNote ? <span className="block text-xs text-muted">Cliente: {i.clientNote}</span> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={i.status === "DONE" ? "success" : i.status === "CLIENT_DONE" ? "warning" : "neutral"}>{ITEM_LABEL[i.status] ?? i.status}{i.files ? ` · ${i.files} arquivo${i.files > 1 ? "s" : ""}` : ""}</Badge>
                    {perms.write && i.status !== "DONE" ? <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => requestItemAction(i.pendingId, clientId, "RECEIVED"))}>Recebido</Button> : null}
                    {perms.write && i.status !== "OPEN" ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => requestItemAction(i.pendingId, clientId, "ILLEGIBLE"))}>Ilegível, pedir de novo</Button> : null}
                    {perms.write && i.status !== "DONE" ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => requestItemAction(i.pendingId, clientId, "WAIVED"))}>Não precisa</Button> : null}
                  </span>
                </li>
              ))}
            </ul>
            {!r.done ? (
              <div className="space-y-2">
                {perms.remind ? (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={r.remindEnabled} disabled={pending} onChange={(e) => run(() => requestReminderAction(r.id, clientId, e.target.checked))} />
                    Lembrar o cliente sozinho do que falta
                  </label>
                ) : null}
                {r.remindEnabled && !officeEnabled ? <Alert tone="warning">O lembrete automático do escritório está desligado: nada será enviado sozinho. <Link href="/atendimento/configuracoes?aba=automaticas#documentos-lembrete" className="underline">Configurar</Link></Alert> : null}
                {r.info ? <p className="text-xs text-muted">{r.info}</p> : null}
                {r.charge ? <SendToClient compact label="Cobrar o que falta agora" target={r.charge} send={(text) => chargeRequestAction(r.id, clientId, text)} /> : null}
              </div>
            ) : null}
          </section>
        ))}
        <ReceivedList clientId={clientId} received={received} choices={choices} canFile={perms.file} canReview={perms.write} />
        {perms.write ? (
          <details>
            <summary className="cursor-pointer text-sm font-semibold text-primary-text">Pedir documentos</summary>
            <form
              className="mt-3 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => createRequestAction({ clientId, caseId: caseId || null, title, items }), undefined, () => { setTitle(""); setItems(""); setCaseId(""); });
              }}
            >
              {lists.length ? (
                <Field label="Começar de uma lista pronta" htmlFor="dr-l">
                  <Select id="dr-l" defaultValue="" onChange={(e) => { const l = lists.find((x) => x.id === e.target.value); if (l) { setTitle(l.title); setItems(l.items.join("\n")); } }}>
                    <option value="">Escolha…</option>
                    {lists.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
                  </Select>
                </Field>
              ) : <p className="text-xs text-muted">Para ter listas prontas por tipo de ação, cadastre em Atendimento → Configurações → Checklists.</p>}
              <Field label="Nome da lista" htmlFor="dr-t"><Input id="dr-t" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} placeholder="Reclamação trabalhista" /></Field>
              <Field label="Documentos (um por linha)" htmlFor="dr-i"><Textarea id="dr-i" value={items} onChange={(e) => setItems(e.target.value)} required rows={5} placeholder={"TRCT\nHolerites dos últimos 3 meses"} /></Field>
              {cases.length ? (
                <Field label="Processo (opcional)" htmlFor="dr-c">
                  <Select id="dr-c" value={caseId} onChange={(e) => setCaseId(e.target.value)}><option value="">Sem processo</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</Select>
                </Field>
              ) : null}
              <Button type="submit" loading={pending}>Criar pedido</Button>
            </form>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** Dentro da conversa: só aparece quando este cliente tem documento pendente. */
export function ChatDocumentRequests({ conversationId }: { conversationId: string }) {
  const [data, setData] = React.useState<{ conversationId: string; clientId: string; canFile: boolean; canReview: boolean; missing: Choice[]; received: Received[] } | null>(null);
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    let alive = true;
    void safeAction(() => chatRequestsAction(conversationId)).then((r) => { if (alive) setData(r.ok && r.data ? { conversationId, ...r.data } : null); });
    return () => { alive = false; };
  }, [conversationId, version]);
  if (!data || data.conversationId !== conversationId || !data.missing.length) return null;
  return (
    <section className="space-y-1" data-testid="chat-document-requests">
      <h4 className="font-semibold uppercase tracking-wide text-primary-text">Documentos pedidos ({data.missing.length})</h4>
      <ul className="list-disc pl-4">{data.missing.map((m) => <li key={m.pendingId}>{m.label}</li>)}</ul>
      <ReceivedList clientId={data.clientId} received={data.received} choices={data.missing} canFile={data.canFile} canReview={data.canReview} after={() => setVersion((v) => v + 1)} />
      <Link href={`/clientes/${data.clientId}?aba=documentos`} className="text-primary-text underline">Abrir o pedido na ficha</Link>
    </section>
  );
}

export function DocumentReminderCard({ settings, templates }: {
  settings: { enabled: boolean; intervalDays: number; maxReminders: number; sendHour: number; templateId: string | null };
  templates: { id: string; name: string }[];
}) {
  const { run, pending, error, done } = useRun();
  const [v, setV] = React.useState({ intervalDays: settings.intervalDays, maxReminders: settings.maxReminders, sendHour: settings.sendHour, templateId: settings.templateId ?? "" });
  const num = (k: "intervalDays" | "maxReminders" | "sendHour", label: string, min: number, max: number) => (
    <Field label={label} htmlFor={`dl-${k}`}><Input id={`dl-${k}`} type="number" min={min} max={max} value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} /></Field>
  );
  return (
    <Card id="documentos-lembrete" className="scroll-mt-5">
      <CardHeader title="Lembrete dos documentos que faltam" description="Cobra o cliente só do que falta. Vale apenas nos pedidos em que o lembrete foi ligado." action={<Badge tone={settings.enabled ? "success" : "neutral"}>{settings.enabled ? "Ligado" : "Desligado"}</Badge>} />
      <CardBody className="space-y-3 text-sm">
        {error ? <Alert tone="error">{error}</Alert> : null}
        {done ? <Alert tone="success">{done}</Alert> : null}
        <p>Sai em dia útil, a partir do horário escolhido e nunca depois das 19 h. Um por dia, no máximo, por telefone. Quem responder PARAR não recebe mais. Na conexão por QR-Code, envio automático aumenta o risco de o número ser bloqueado.</p>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(() => reminderSettingsAction({ ...v, templateId: v.templateId || null }), "Configuração salva."); }}>
          <div className="grid gap-2 sm:grid-cols-3">
            {num("intervalDays", "A cada quantos dias", 1, 30)}
            {num("maxReminders", "Máximo de lembretes", 1, 10)}
            {num("sendHour", "A partir de que hora", 8, 18)}
          </div>
          <Field label="Modelo aprovado pela Meta (usado depois de 24 h sem resposta)" htmlFor="dl-t" hint="Variáveis: {{1}} nome, {{2}} documentos que faltam, {{3}} escritório. Sem modelo, fora das 24 h o lembrete não sai.">
            <Select id="dl-t" value={v.templateId} onChange={(e) => setV({ ...v, templateId: e.target.value })}><option value="">Sem modelo</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
          </Field>
          <Button type="submit" variant="secondary" loading={pending}>Salvar</Button>
        </form>
        <Button loading={pending} variant={settings.enabled ? "secondary" : "primary"} onClick={() => { if (settings.enabled || window.confirm("Ligar o lembrete automático? O sistema passará a escrever sozinho aos clientes nos pedidos com lembrete ligado.")) run(() => reminderSwitchAction(!settings.enabled)); }}>{settings.enabled ? "Desligar lembrete automático" : "Ligar lembrete automático"}</Button>
      </CardBody>
    </Card>
  );
}
