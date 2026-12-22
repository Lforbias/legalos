"use client";

import * as React from "react";
import { AlertCircle, ChevronDown, ChevronRight, Download, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates/format";
import { formatBytes } from "@/lib/format/phone";
import { explainMovement } from "@/lib/judicial/movement-explain";
import { EVENT_KIND_LABEL } from "@/modules/cases/schemas";
import { SendToClient, type SendTarget } from "@/modules/whatsapp/send-to-client";
import { EventTags } from "./event-tags";
import { MovementAi } from "./movement-ai";
import type { MovementInterpretation } from "@/server/services/movement-ai.service";

type TimelineDocument = {
  id: string | null;
  externalId: string | null;
  label: string | null;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  status: "captured" | "pending" | "failed" | "not_available";
  error: string | null;
};

export type TimelineTreeEvent = {
  id: string;
  source: "IMPORTED" | "INTERNAL" | "AUTOMATIC";
  kind: string;
  title: string;
  description: string | null;
  occurredAt: string;
  authorName: string | null;
  courtEventNumber: string | null;
  documents: TimelineDocument[];
  instance?: string;
  tags?: string[];
  interpretation?: MovementInterpretation | null;
};

const sourceText = {
  IMPORTED: "Importado do tribunal",
  INTERNAL: "Registro interno",
  AUTOMATIC: "Automático do sistema",
} as const;

const statusText = {
  captured: "Salvo no LegalOS",
  pending: "Pendente de captura",
  failed: "Falha na captura",
  not_available: "Indisponível no tribunal",
} as const;

function canPreview(mimeType: string | null) {
  return mimeType !== null && ["application/pdf", "image/png", "image/jpeg", "text/html"].includes(mimeType.split(";")[0]!.trim().toLowerCase());
}

function documentKey(eventId: string, document: TimelineDocument, index: number) {
  return document.id ?? document.externalId ?? `${eventId}-${index}`;
}

export function TimelineTree({ events, timezone, instanceOrder, caseId, canWrite = false, clientTargets = [], canInterpret = false }: { events: TimelineTreeEvent[]; timezone: string; instanceOrder?: string[]; caseId?: string; canWrite?: boolean; clientTargets?: SendTarget[]; canInterpret?: boolean }) {
  const groups = instanceOrder
    ? [...instanceOrder, ...new Set(events.map((e) => e.instance ?? "Instância não informada"))].filter((v, i, a) => a.indexOf(v) === i).map((label) => ({ label, events: events.filter((e) => (e.instance ?? "Instância não informada") === label) })).filter((g) => g.events.length)
    : [{ label: "", events }];
  const [closedGroups, setClosedGroups] = React.useState<Set<string>>(new Set());
  const sendable = clientTargets.filter((t) => !t.blockedReason);
  const firstDocument = events.flatMap((event) => event.documents.map((document, index) => ({ event, document, index })))
    .find(({ document }) => document.status === "captured" && document.id && canPreview(document.mimeType));
  const [selectedKey, setSelectedKey] = React.useState<string | null>(() => firstDocument ? documentKey(firstDocument.event.id, firstDocument.document, firstDocument.index) : null);
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set(firstDocument ? [firstDocument.event.id] : []));

  const selectedDocument = events.flatMap((event) => event.documents.map((document, index) => ({
    event, document, key: documentKey(event.id, document, index),
  }))).find((item) => item.key === selectedKey) ?? null;

  const toggle = (eventId: string) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(eventId)) next.delete(eventId);
    else next.add(eventId);
    return next;
  });

  function chooseDocument(eventId: string, key: string) {
    setExpanded((current) => new Set(current).add(eventId));
    setSelectedKey(key);
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,0.82fr)_minmax(0,1.55fr)]">
      <div className="space-y-2 lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2">
        {events.length === 0 ? <p className="text-sm text-muted">Nenhum evento para este filtro.</p> : null}
        {groups.map((group) => {
          const closed = closedGroups.has(group.label);
          return (
            <section key={group.label || "all"} className="space-y-2" aria-label={group.label || undefined}>
              {group.label ? (
                <button type="button" aria-expanded={!closed} onClick={() => setClosedGroups((cur) => { const n = new Set(cur); if (n.has(group.label)) n.delete(group.label); else n.add(group.label); return n; })} className="flex w-full items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-left text-sm font-semibold">
                  {closed ? <ChevronRight className="h-4 w-4" aria-hidden /> : <ChevronDown className="h-4 w-4" aria-hidden />}{group.label}<span className="ml-auto text-xs font-normal text-muted">{group.events.length}</span>
                </button>
              ) : null}
              {closed ? null : (
                <ol className="relative space-y-2 border-l border-border pl-5">
                  {group.events.map((event) => {
                    const isExpanded = expanded.has(event.id);
                    const explained = event.source === "IMPORTED" ? explainMovement(event.title, event.description) : null;
                    return (
                      <li key={event.id} className="relative">
                        <span className="absolute -left-[27px] top-2 flex h-4 w-4 items-center justify-center rounded-full border border-border bg-surface">
                          <span className={`h-2 w-2 rounded-full ${event.source === "IMPORTED" ? "bg-primary" : event.source === "INTERNAL" ? "bg-accent" : "bg-muted"}`} />
                        </span>
                        <article className="overflow-hidden rounded-lg border border-border bg-surface">
                          <div className="p-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-sm font-semibold">{event.courtEventNumber && /^\d+$/.test(event.courtEventNumber) ? <span className="mr-1.5 font-mono text-muted">#{event.courtEventNumber}</span> : null}{event.title}</p>
                              <Badge tone={event.source === "IMPORTED" ? "info" : event.source === "INTERNAL" ? "accent" : "neutral"}>{sourceText[event.source]}</Badge>
                              {event.kind !== "NOTE" ? <span className="text-xs text-muted">{EVENT_KIND_LABEL[event.kind] ?? event.kind}</span> : null}
                            </div>
                            {explained ? (
                              <div className={`mt-2 rounded-md border px-2.5 py-1.5 text-sm ${explained.level === "acao" ? "border-warning/40 bg-warning-bg" : "border-border bg-surface-2"}`} data-testid="movement-explained">
                                <span className="font-medium">Em português:</span> {explained.plain}
                                {explained.next ? <span className="block text-xs text-muted"><span className="font-medium text-fg">Próximo passo:</span> {explained.next}</span> : null}
                              </div>
                            ) : null}
                            {event.description ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted">{event.description}</p> : null}
                            <p className="mt-2 text-xs text-muted">{formatDateTime(new Date(event.occurredAt), timezone)}{event.authorName ? ` · ${event.authorName}` : ""}</p>
                            {caseId && (canWrite || (event.tags?.length ?? 0) > 0) ? <EventTags caseId={caseId} eventId={event.id} tags={event.tags ?? []} canWrite={canWrite} /> : null}
                            {event.source === "IMPORTED" ? <MovementAi eventId={event.id} result={event.interpretation ?? null} canAsk={canInterpret} /> : null}
                            {event.source === "IMPORTED" && sendable.length ? (
                              <div className="mt-2 flex flex-wrap gap-2">
                                {sendable.map((t) => <SendToClient key={t.clientId} ai={canInterpret ? { kind: "movement", id: event.id } : undefined} compact source="case" caseId={caseId} target={{ ...t, suggested: event.interpretation?.textoCliente ? event.interpretation.textoCliente : explained ? `Olá, ${t.name.split(" ")[0]}! Novidade no seu processo em ${formatDateTime(new Date(event.occurredAt), timezone).slice(0, 10)}: ${explained.client}. Qualquer dúvida, estamos à disposição.` : `Olá, ${t.name.split(" ")[0]}! Houve uma movimentação no seu processo em ${formatDateTime(new Date(event.occurredAt), timezone).slice(0, 10)}: ${event.title}. Qualquer dúvida, estamos à disposição.` }} />)}
                              </div>
                            ) : null}
                            {event.documents.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => toggle(event.id)}
                                aria-expanded={isExpanded}
                                className="mt-3 inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 text-xs font-medium hover:bg-surface-3"
                              >
                                {isExpanded ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                                <FileText className="h-3.5 w-3.5" aria-hidden />
                                {event.documents.length} {event.documents.length === 1 ? "documento" : "documentos"}
                              </button>
                            ) : null}
                          </div>

                          {isExpanded ? (
                            <div className="border-t border-border bg-surface-2/50 px-3 py-2">
                              <ul className="space-y-1.5">
                                {event.documents.map((document, index) => {
                                  const key = documentKey(event.id, document, index);
                                  const isSelected = selectedKey === key;
                                  return (
                                    <li key={key}>
                                      <button
                                        type="button"
                                        onClick={() => chooseDocument(event.id, key)}
                                        aria-pressed={isSelected}
                                        className={`flex w-full items-start justify-between gap-2 rounded-md border p-2 text-left hover:bg-surface-3 ${isSelected ? "border-primary bg-info-bg" : "border-transparent bg-surface"}`}
                                      >
                                        <span className="flex min-w-0 items-start gap-2">
                                          <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
                                          <span className="min-w-0">
                                            <span className="block truncate text-sm font-medium">{document.label ? `${document.label} · ` : ""}{document.name}</span>
                                            <span className="block text-xs text-muted">{statusText[document.status]}{document.sizeBytes !== null ? ` · ${formatBytes(document.sizeBytes)}` : ""}</span>
                                          </span>
                                        </span>
                                        {document.status === "captured" && document.id ? <span className="shrink-0 text-[11px] text-primary-text">Abrir</span> : null}
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          ) : null}
                        </article>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          );
        })}
      </div>

      <aside aria-label="Visualizador de documentos" className="flex min-h-[28rem] flex-col overflow-hidden rounded-lg border border-border bg-surface lg:sticky lg:top-4 lg:h-[calc(100vh-14rem)]">
        <div className="flex min-h-[4.25rem] items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted">VISUALIZADOR</p>
            <p className="truncate text-sm font-semibold" title={selectedDocument?.document.name ?? ""}>{selectedDocument?.document.name ?? "Selecione um documento"}</p>
            {selectedDocument ? <p className="truncate text-xs text-muted">{selectedDocument.event.courtEventNumber ? `Evento #${selectedDocument.event.courtEventNumber} · ` : ""}{selectedDocument.event.title}</p> : null}
          </div>
          {selectedDocument?.document.status === "captured" && selectedDocument.document.id ? (
            <a href={`/api/documents/${selectedDocument.document.id}`} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 text-xs hover:bg-surface-3">
              <Download className="h-3.5 w-3.5" aria-hidden /> Baixar
            </a>
          ) : null}
        </div>
        <div className="relative min-h-0 flex-1 bg-surface-2">
          {selectedDocument?.document.status === "captured" && selectedDocument.document.id && canPreview(selectedDocument.document.mimeType) ? (
            <iframe
              src={`/api/documents/${selectedDocument.document.id}?inline=1`}
              title={`Visualização de ${selectedDocument.document.name}`}
              sandbox={selectedDocument.document.mimeType?.split(";")[0]?.trim().toLowerCase() === "text/html" ? "" : undefined}
              className="absolute inset-0 h-full w-full bg-white"
            />
          ) : selectedDocument?.document.status === "captured" && selectedDocument.document.id ? (
            <div className="flex h-full min-h-[28rem] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
              <FileText className="h-8 w-8" aria-hidden />
              Este formato não tem prévia no painel. Use o botão Baixar para abrir o arquivo.
            </div>
          ) : selectedDocument ? (
            <div className="flex h-full min-h-[28rem] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
              <AlertCircle className="h-8 w-8" aria-hidden />
              <span className="font-medium">{statusText[selectedDocument.document.status]}</span>
              {selectedDocument.document.error ? <span className="max-w-xl whitespace-pre-wrap text-xs">{selectedDocument.document.error}</span> : <span>O documento aparecerá aqui quando estiver disponível no LegalOS.</span>}
            </div>
          ) : (
            <div className="flex h-full min-h-[28rem] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
              <FileText className="h-8 w-8" aria-hidden />
              <span>Selecione um documento na árvore de eventos para visualizá-lo aqui.</span>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
