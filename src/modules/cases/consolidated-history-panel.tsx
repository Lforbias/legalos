"use client";

import * as React from "react";
import { Download, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/dates/format";
import { formatBytes } from "@/lib/format/phone";

export type ConsolidatedHistoryRow = {
  at: string;
  source: string;
  title: string;
  detail?: string;
  href?: string;
  documentId?: string;
  documentMimeType?: string;
  documentSizeBytes?: number;
  by?: string;
};

function canPreview(mimeType?: string) {
  return Boolean(mimeType && ["application/pdf", "image/png", "image/jpeg", "text/html"].includes(mimeType.split(";")[0]!.trim().toLowerCase()));
}

export function ConsolidatedHistoryPanel({ items, timezone }: { items: ConsolidatedHistoryRow[]; timezone: string }) {
  const documents = items.filter((item): item is ConsolidatedHistoryRow & { documentId: string } => Boolean(item.documentId));
  const firstPreviewable = documents.find((item) => canPreview(item.documentMimeType));
  const [selectedId, setSelectedId] = React.useState<string | null>(() => firstPreviewable?.documentId ?? null);
  const selected = documents.find((item) => item.documentId === selectedId) ?? null;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,0.82fr)_minmax(0,1.55fr)]">
      <div className="lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2">
        {items.length === 0 ? <p className="text-sm text-muted">Sem registros.</p> : null}
        <ol className="relative space-y-2 border-l border-border pl-5">
          {items.map((item, index) => {
            const isDocument = Boolean(item.documentId);
            const isSelected = isDocument && item.documentId === selectedId;
            return (
              <li key={`${item.source}-${item.at}-${index}`} className="relative">
                <span className="absolute -left-[25px] top-2 h-2 w-2 rounded-full bg-primary" aria-hidden />
                <div className={`rounded-lg border p-3 ${isSelected ? "border-primary bg-info-bg" : "border-border bg-surface"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{item.source}</Badge>
                    <span className="text-xs text-muted">{formatDateTime(new Date(item.at), timezone)}{item.by ? ` · por ${item.by}` : ""}</span>
                  </div>
                  <p className="mt-1 text-sm">
                    {isDocument ? (
                      <button type="button" className="text-left font-medium text-primary-text hover:underline" onClick={() => setSelectedId(item.documentId!)} aria-pressed={isSelected}>
                        {item.title}
                      </button>
                    ) : item.href ? (
                      <a className="text-primary-text hover:underline" href={item.href}>{item.title}</a>
                    ) : item.title}
                  </p>
                  {item.detail ? <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted">{item.detail}</p> : null}
                  {isDocument ? <p className="mt-1 text-xs text-muted">{item.documentSizeBytes !== undefined ? `${formatBytes(item.documentSizeBytes)} · ` : ""}{canPreview(item.documentMimeType) ? "Abrir no painel" : "Prévia indisponível"}</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <aside aria-label="Visualizador do histórico" className="flex min-h-[28rem] flex-col overflow-hidden rounded-lg border border-border bg-surface lg:sticky lg:top-4 lg:h-[calc(100vh-14rem)]">
        <div className="flex min-h-[4.25rem] items-center justify-between gap-3 border-b border-border px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted">DOCUMENTOS DO HISTÓRICO</p>
            <p className="truncate text-sm font-semibold" title={selected?.title ?? ""}>{selected?.title ?? "Selecione um documento"}</p>
          </div>
          {selected ? (
            <a href={`/api/documents/${selected.documentId}`} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface-2 px-2.5 text-xs hover:bg-surface-3">
              <Download className="h-3.5 w-3.5" aria-hidden /> Baixar
            </a>
          ) : null}
        </div>
        <div className="relative min-h-0 flex-1 bg-surface-2">
          {selected && canPreview(selected.documentMimeType) ? (
            <iframe
              src={`/api/documents/${selected.documentId}?inline=1`}
              title={`Visualização de ${selected.title}`}
              sandbox={selected.documentMimeType?.split(";")[0]?.trim().toLowerCase() === "text/html" ? "" : undefined}
              className="absolute inset-0 h-full w-full bg-white"
            />
          ) : selected ? (
            <div className="flex h-full min-h-[28rem] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
              <FileText className="h-8 w-8" aria-hidden />Este formato não tem prévia. Baixe o arquivo para abri-lo.
            </div>
          ) : (
            <div className="flex h-full min-h-[28rem] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted">
              <FileText className="h-8 w-8" aria-hidden />Selecione um documento na lista do histórico.
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
