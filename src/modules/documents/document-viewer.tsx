"use client";

import { Download, ExternalLink, FileText, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { createPortal } from "react-dom";

export type ViewerDocument = { id: string; name: string; mimeType?: string };

type Kind = "pdf" | "image" | "text" | "none";

const baseMime = (mime: string | undefined) => (mime ?? "").split(";")[0]!.trim().toLowerCase();

/** O que dá para mostrar dentro do LegalOS. Office/OpenDocument fica só para baixar (o navegador não renderiza). */
export function viewerKind(doc: ViewerDocument): Kind {
  const m = baseMime(doc.mimeType);
  const ext = doc.name.toLowerCase().split(".").pop() ?? "";
  if (m === "application/pdf" || (!m && ext === "pdf")) return "pdf";
  if (m === "image/png" || m === "image/jpeg" || (!m && ["png", "jpg", "jpeg"].includes(ext))) return "image";
  if (m === "text/plain" || m === "text/csv" || (!m && ["txt", "csv"].includes(ext))) return "text";
  return "none";
}

/** Janela suspensa para ver o documento sem sair da página. Esc, clique fora ou o X fecham. */
export function DocumentViewer({ doc, onClose }: { doc: ViewerDocument; onClose: () => void }) {
  const kind = viewerKind(doc);
  const src = `/api/documents/${doc.id}?inline=1`;
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const [text, setText] = React.useState<string | null>(null);
  const [textError, setTextError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      back?.focus?.();
    };
  }, [onClose]);

  React.useEffect(() => {
    if (kind !== "text") return;
    const ctrl = new AbortController();
    fetch(src, { signal: ctrl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Não foi possível abrir o arquivo.");
        setText(await r.text());
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setTextError(e instanceof Error ? e.message : "Não foi possível abrir o arquivo.");
      });
    return () => ctrl.abort();
  }, [kind, src]);

  const iconBtn = "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg";

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-3 sm:p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="document-viewer"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Visualizar ${doc.name}`}
        className="flex h-full max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const f = [...e.currentTarget.querySelectorAll<HTMLElement>("button, a[href], iframe")];
          if (!f.length) return;
          const first = f[0]!;
          const last = f[f.length - 1]!;
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <FileText className="h-4 w-4 shrink-0 text-muted" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm font-medium" title={doc.name}>{doc.name}</p>
          <Link href={`/documentos/${doc.id}`} className={iconBtn} title="Versões, Drive e detalhes">
            <ExternalLink className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Abrir página</span>
          </Link>
          <a href={`/api/documents/${doc.id}`} className={iconBtn} aria-label={`Baixar ${doc.name}`}>
            <Download className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Baixar</span>
          </a>
          <button ref={closeRef} type="button" onClick={onClose} className={iconBtn} aria-label="Fechar" title="Fechar (Esc)">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </header>

        <div className="min-h-0 flex-1 bg-surface-2">
          {kind === "pdf" ? (
            <iframe src={src} title={`Prévia de ${doc.name}`} className="h-full w-full border-0 bg-white" />
          ) : kind === "image" ? (
            <div className="flex h-full w-full items-center justify-center overflow-auto p-4">
              {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado servido pela rota autenticada */}
              <img src={src} alt={doc.name} className="max-h-full max-w-full object-contain" />
            </div>
          ) : kind === "text" ? (
            <div className="h-full overflow-auto bg-surface p-4">
              {textError ? (
                <p role="alert" className="text-sm text-danger">{textError}</p>
              ) : text === null ? (
                <p className="text-sm text-muted">Carregando…</p>
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{text}</pre>
              )}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <FileText className="h-10 w-10 text-muted" aria-hidden />
              <p className="max-w-sm text-sm text-muted">Este formato (Word, Excel, PowerPoint ou OpenDocument) não abre dentro do navegador. Baixe o arquivo para ver.</p>
              <a href={`/api/documents/${doc.id}`} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-3">
                <Download className="h-4 w-4" aria-hidden /> Baixar
              </a>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
