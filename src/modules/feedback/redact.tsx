"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";

/** Arrastar sobre a imagem cobre a área com uma tarja. A imagem enviada já sai sem o conteúdo coberto. */
export function RedactImage({ file, onDone }: { file: File; onDone: (next: File) => void }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const start = React.useRef<{ x: number; y: number } | null>(null);
  const [marks, setMarks] = React.useState(0);
  const [open, setOpen] = React.useState(false);

  async function load() {
    setOpen(true);
    setMarks(0);
    const bitmap = await createImageBitmap(file);
    const c = canvas.current;
    if (!c) return;
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext("2d")?.drawImage(bitmap, 0, 0);
  }
  const point = (e: React.PointerEvent) => {
    const c = canvas.current!, r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * c.width) / r.width, y: ((e.clientY - r.top) * c.height) / r.height };
  };
  function up(e: React.PointerEvent) {
    const a = start.current;
    start.current = null;
    if (!a) return;
    const b = point(e);
    if (Math.abs(a.x - b.x) < 4 || Math.abs(a.y - b.y) < 4) return;
    const g = canvas.current!.getContext("2d")!;
    g.fillStyle = "#000";
    g.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    setMarks((m) => m + 1);
  }
  function save() {
    canvas.current?.toBlob((blob) => {
      if (blob) onDone(new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }));
      setOpen(false);
    }, "image/jpeg", 0.85);
  }
  return (
    <div className="space-y-2 text-xs">
      {open ? null : <button type="button" className="underline" onClick={() => void load()}>Cobrir dados na imagem</button>}
      <div className={open ? "space-y-2" : "hidden"}>
        <p className="text-muted">Arraste sobre nomes, números e o que mais não deva aparecer.</p>
        <canvas ref={canvas} className="max-h-64 max-w-full touch-none cursor-crosshair rounded border border-border" onPointerDown={(e) => { start.current = point(e); e.currentTarget.setPointerCapture(e.pointerId); }} onPointerUp={up} />
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={!marks} onClick={save}>Usar imagem coberta</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancelar</Button>
        </div>
      </div>
    </div>
  );
}
