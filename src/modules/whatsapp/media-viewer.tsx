"use client";

import { ChevronLeft, ChevronRight, Download, ExternalLink, Play, X, ZoomIn, ZoomOut } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";

export type ViewerItem = { id: string; kind: "image" | "video"; src: string; name: string | null; caption: string | null; author: string; at: string };

const Ctx = React.createContext<((id: string) => void) | null>(null);
/** Abre o visualizador na mídia da mensagem `id` (sem provedor: abre o arquivo em outra aba). */
export const useOpenMedia = () => React.useContext(Ctx);

const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Visualizador de fotos e vídeos da conversa (como o do WhatsApp Web): tela cheia, setas, miniaturas, zoom e baixar. */
export function MediaViewerProvider({ items, children }: { items: ViewerItem[]; children: React.ReactNode }) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  const index = openId ? items.findIndex((x) => x.id === openId) : -1;
  return (
    <Ctx.Provider value={setOpenId}>
      {children}
      {index >= 0 ? <Viewer items={items} index={index} onIndex={(i) => setOpenId(items[i]?.id ?? null)} onClose={() => setOpenId(null)} /> : null}
    </Ctx.Provider>
  );
}

function Viewer({ items, index, onIndex, onClose }: { items: ViewerItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const item = items[index]!;
  const [zoomAt, setZoomAt] = React.useState<{ idx: number; x: number; y: number } | null>(null);
  const zoom = zoomAt && zoomAt.idx === index ? zoomAt : null;
  const setZoom = (z: { x: number; y: number } | null | ((z: { x: number; y: number } | null) => { x: number; y: number } | null)) => {
    const v = typeof z === "function" ? z(zoom) : z;
    setZoomAt(v ? { idx: index, ...v } : null);
  };
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const stripRef = React.useRef<HTMLDivElement>(null);
  const back = React.useRef<Element | null>(null);
  const prev = index > 0 ? index - 1 : null;
  const next = index < items.length - 1 ? index + 1 : null;

  React.useEffect(() => {
    back.current = document.activeElement;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      (back.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  React.useEffect(() => {
    stripRef.current?.querySelector(`[data-idx="${index}"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [index]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && prev !== null && !(e.target instanceof HTMLVideoElement)) onIndex(prev);
      else if (e.key === "ArrowRight" && next !== null && !(e.target instanceof HTMLVideoElement)) onIndex(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prev, next, onIndex, onClose]);

  const btn = "flex h-10 w-10 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white";
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Visualizador de mídia" className="fixed inset-0 z-[100] flex flex-col bg-[var(--wa-viewer)] text-white" data-testid="wa-media-viewer"
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const f = [...e.currentTarget.querySelectorAll<HTMLElement>("button, a[href], video[controls]")];
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }}>
      <header className="flex h-16 shrink-0 items-center gap-3 px-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium">{item.author}</p>
          <p className="truncate text-[13px] text-white/60">{when(item.at)}{items.length > 1 ? ` · ${index + 1} de ${items.length}` : ""}</p>
        </div>
        {item.kind === "image" ? (
          <button type="button" className={btn} onClick={() => setZoom((z) => (z ? null : { x: 50, y: 50 }))} aria-label={zoom ? "Diminuir zoom" : "Aumentar zoom"} title={zoom ? "Diminuir zoom" : "Aumentar zoom"}>
            {zoom ? <ZoomOut className="h-5 w-5" aria-hidden /> : <ZoomIn className="h-5 w-5" aria-hidden />}
          </button>
        ) : null}
        <a href={item.src} target="_blank" rel="noopener noreferrer" className={btn} aria-label="Abrir em outra aba" title="Abrir em outra aba"><ExternalLink className="h-5 w-5" aria-hidden /></a>
        <a href={item.src} download={item.name ?? true} className={btn} aria-label="Baixar" title="Baixar"><Download className="h-5 w-5" aria-hidden /></a>
        <button ref={closeRef} type="button" className={btn} onClick={onClose} aria-label="Fechar" title="Fechar (Esc)"><X className="h-6 w-6" aria-hidden /></button>
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-16" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {prev !== null ? (
          <button type="button" className="absolute left-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60" onClick={() => onIndex(prev)} aria-label="Anterior"><ChevronLeft className="h-6 w-6" aria-hidden /></button>
        ) : null}
        {item.kind === "image" ? (
          <div className={`flex max-h-full max-w-full items-center justify-center overflow-hidden ${zoom ? "cursor-zoom-out" : "cursor-zoom-in"}`}
            onClick={(e) => {
              if (zoom) return setZoom(null);
              const r = e.currentTarget.getBoundingClientRect();
              setZoom({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 });
            }}
            onMouseMove={(e) => {
              if (!zoom) return;
              const r = e.currentTarget.getBoundingClientRect();
              setZoom({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 });
            }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img key={item.id} src={item.src} alt={item.caption ?? item.name ?? "Imagem"} className="max-h-[calc(100vh-13rem)] max-w-full select-none object-contain transition-transform duration-150" style={zoom ? { transform: "scale(2.5)", transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined} draggable={false} />
          </div>
        ) : (
          <video key={item.id} src={item.src} controls autoPlay playsInline className="max-h-[calc(100vh-13rem)] max-w-full bg-black" aria-label={item.caption ?? "Vídeo"} />
        )}
        {next !== null ? (
          <button type="button" className="absolute right-3 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60" onClick={() => onIndex(next)} aria-label="Próxima"><ChevronRight className="h-6 w-6" aria-hidden /></button>
        ) : null}
      </div>

      {item.caption ? <p className="mx-auto max-w-3xl shrink-0 whitespace-pre-wrap break-words px-6 pt-2 text-center text-[14.5px] text-white/90">{item.caption}</p> : null}

      {items.length > 1 ? (
        <div ref={stripRef} className="wa-scroll flex h-24 shrink-0 items-center gap-2 overflow-x-auto border-t border-white/10 px-4" aria-label="Miniaturas">
          <span className="flex-1" />
          {items.map((x, i) => (
            <button key={x.id} type="button" data-idx={i} onClick={() => onIndex(i)} aria-label={`${x.kind === "video" ? "Vídeo" : "Imagem"} ${i + 1}`} aria-current={i === index ? "true" : undefined}
              className={`relative h-[60px] w-[60px] shrink-0 overflow-hidden rounded-md transition ${i === index ? "ring-2 ring-white" : "opacity-60 hover:opacity-100"}`}>
              {x.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={x.src} alt="" loading="lazy" className="h-full w-full object-cover" />
              ) : (
                <>
                  <video src={`${x.src}#t=0.1`} preload="metadata" muted className="h-full w-full bg-black object-cover" aria-hidden />
                  <Play className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 fill-white text-white" aria-hidden />
                </>
              )}
            </button>
          ))}
          <span className="flex-1" />
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
