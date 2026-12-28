"use client";

import * as React from "react";
import { Copy, FileDown, Sparkles } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/form";
import { saveDraftDocumentAction } from "@/modules/ai/actions";
import { draftFromNoticeAction } from "./central-notice-actions";

type Draft = { decided: string; todo: string; minuta: string; sources?: { decisions: string[]; model: string | null } };

/** Intimação → minuta: a IA lê a publicação, a decisão nos autos, o histórico e o modelo do escritório. */
export function NoticeDraftPanel({ noticeId, caseId, initial, available, reason }: { noticeId: string; caseId: string | null; initial: Draft | null; available: boolean; reason: string | null }) {
  const [d, setD] = React.useState<Draft | null>(initial);
  const [text, setText] = React.useState(initial?.minuta ?? "");
  const [pending, start] = React.useTransition();
  const [msg, setMsg] = React.useState<{ tone: "success" | "error"; text: string } | null>(null);
  if (!available) return <p className="text-sm text-muted">{reason ?? "A IA não está disponível."}</p>;
  if (!caseId) return <p className="text-sm text-muted">Vincule a publicação a um processo para a IA ler os autos e o histórico.</p>;
  return (
    <div className="space-y-3 text-sm" data-testid="notice-draft">
      <Button size="sm" loading={pending} onClick={() => start(async () => {
        setMsg(null);
        const r = await draftFromNoticeAction(noticeId);
        if (!r.ok) { setMsg({ tone: "error", text: r.message ?? "A IA não conseguiu preparar agora." }); return; }
        setD(r.data!); setText(r.data!.minuta);
      })}><Sparkles className="h-4 w-4" aria-hidden />{d ? "Preparar de novo" : "Ler a decisão e preparar a minuta"}</Button>
      {pending ? <p className="text-xs text-muted">Lendo a publicação, a decisão nos autos e o histórico… leva até um minuto.</p> : null}
      {d ? (
        <>
          {d.sources ? <p className="text-xs text-muted">Leu: publicação{d.sources.decisions.length ? `, ${d.sources.decisions.join(", ")}` : " (nenhuma decisão com texto nos autos)"}{d.sources.model ? `; seguiu o modelo do escritório “${d.sources.model}”` : ""}.</p> : null}
          {d.decided ? <div><p className="font-medium">O que foi decidido</p><p className="whitespace-pre-line text-muted">{d.decided}</p></div> : null}
          {d.todo ? <div><p className="font-medium">O que fazer</p><p className="whitespace-pre-line text-muted">{d.todo}</p></div> : null}
          {text ? (
            <>
              <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={16} aria-label="Minuta" />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard.writeText(text); setMsg({ tone: "success", text: "Minuta copiada." }); }}><Copy className="h-4 w-4" aria-hidden />Copiar</Button>
                <Button size="sm" variant="secondary" loading={pending} onClick={() => start(async () => {
                  const r = await saveDraftDocumentAction(caseId, { title: "Minuta da intimação", text });
                  setMsg(r.ok ? { tone: "success", text: "Minuta salva nos documentos do processo." } : { tone: "error", text: r.message ?? "Não foi possível salvar." });
                })}><FileDown className="h-4 w-4" aria-hidden />Salvar no processo</Button>
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {msg ? <Alert tone={msg.tone}>{msg.text}</Alert> : null}
    </div>
  );
}
