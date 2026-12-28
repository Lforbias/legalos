"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { sendToClientAction } from "./actions";
import { prepareMessageAction } from "./draft-actions";

export type SendTarget = { clientId: string; name: string; blockedReason: string | null; suggested: string };

/**
 * "Enviar por WhatsApp": mostra o texto sugerido, a pessoa lê/edita e clica em enviar. Nada sai sem esse clique.
 * `compact` mostra só um botão pequeno que abre o campo (para listas).
 */
/**
 * `ai` (movimentação ou tarefa): ao abrir, a IA prepara o texto. Só substitui o que a pessoa ainda não editou, e o botão
 * Enviar espera a preparação terminar para o texto não mudar na hora do clique. Falhou: fica o texto padrão.
 */
export function SendToClient({ target, source, caseId, compact = false, ai, label, send: sendWith }: { target: SendTarget; source?: "case" | "client" | "birthday" | "task"; caseId?: string; compact?: boolean; ai?: { kind: "movement" | "task"; id: string }; label?: string; send?: (text: string) => ReturnType<typeof sendToClientAction> }) {
  const [open, setOpen] = React.useState(false);
  const [text, setText] = React.useState(target.suggested);
  const [msg, setMsg] = React.useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [pending, start] = React.useTransition();
  const [edited, setEdited] = React.useState(false);
  const editedRef = React.useRef(false);
  const [aiNote, setAiNote] = React.useState<{ summary: string | null; warning: string | null } | null>(null);
  const [preparing, setPreparing] = React.useState(false);
  const asked = React.useRef(false);
  const openComposer = () => {
    setOpen(true);
    setMsg(null);
    if (!editedRef.current && !asked.current) setText(target.suggested);
    if (!ai || asked.current) return;
    asked.current = true;
    setPreparing(true);
    void (async () => {
      const r = await prepareMessageAction(ai.kind, ai.id).catch(() => null);
      if (r?.ok && r.data) {
        const d = r.data;
        if (d.text && !editedRef.current) setText(d.text);
        setAiNote({ summary: d.summary, warning: d.text ? (editedRef.current ? "O texto que você editou foi mantido." : null) : "A IA não sugeriu um texto. Ficou o texto padrão." });
      } else {
        asked.current = false; // pode tentar de novo ao reabrir
        setAiNote({ summary: null, warning: `${r && !r.ok && r.message ? r.message : "A IA não respondeu."} Ficou o texto padrão.` });
      }
      setPreparing(false);
    })();
  };
  const send = () => start(async () => {
    const r = sendWith ? await sendWith(text) : await sendToClientAction({ clientId: target.clientId, caseId: caseId ?? null, text }, source!);
    if (r.ok && r.data && !r.data.error) { setMsg({ tone: "success", text: `Enviado para ${target.name}.` }); setOpen(false); }
    else setMsg({ tone: "error", text: r.ok && r.data?.error ? `Não foi entregue: ${r.data.error}` : (r.fieldErrors ? Object.values(r.fieldErrors).flat().filter(Boolean).join(" ") : "") || r.message || "Não foi possível enviar." });
  });
  return (
    <div className={compact ? (open ? "block w-full basis-full" : "inline-block max-w-full") : "min-w-0 max-w-full space-y-2"} data-testid="send-client">
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
      {target.blockedReason ? (
        <p className="text-xs text-muted [overflow-wrap:anywhere]" data-testid="send-client-blocked">{target.name}: {target.blockedReason}</p>
      ) : !open ? (
        <Button size="sm" variant="secondary" className="h-auto min-h-8 max-w-full whitespace-normal py-1.5 text-left [overflow-wrap:anywhere]" onClick={openComposer} data-testid="send-client-open">{label ?? "Enviar por WhatsApp"}{compact ? "" : ` para ${target.name}`}</Button>
      ) : (
        <div className="space-y-2 rounded-md border border-border p-3">
          <p className="text-xs text-muted">Revise a mensagem para <strong>{target.name}</strong>. Ela só é enviada quando você clicar em Enviar.</p>
          {preparing ? <p className="text-xs text-muted" role="status">A IA está preparando a mensagem…</p> : null}
          {aiNote?.summary ? <p className="whitespace-pre-wrap text-xs" data-testid="send-client-ai"><span className="font-medium">Leitura da IA (confira):</span> {aiNote.summary}</p> : null}
          {aiNote?.warning ? <p className="text-xs text-muted">{aiNote.warning}</p> : null}
          <Textarea rows={4} maxLength={1000} value={text} onChange={(e) => { editedRef.current = true; setEdited(true); setText(e.target.value); }} aria-label={`Mensagem para ${target.name}`} data-testid="send-client-text" />
          <div className="flex gap-2">
            <Button size="sm" loading={pending} disabled={preparing && !edited} onClick={send} data-testid="send-client-submit">Enviar</Button>
            <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>Cancelar</Button>
          </div>
        </div>
      )}
    </div>
  );
}
