import * as React from "react";

/**
 * Texto de mensagem com a formatação do WhatsApp: *negrito*, _itálico_, ~riscado~, ```monoespaçado``` e links clicáveis.
 * Gera nós React (nunca HTML cru), então o texto do cliente não injeta nada na página.
 */
const TOKEN = /(```[\s\S]+?```)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|(www\.[^\s<]+[^\s<.,;:!?)\]'"])|(\*[^*\n]+\*)|(_[^_\n]+_)|(~[^~\n]+~)/g;
const EDGE = /[\s.,;:!?()[\]"'«»-]/;

function canWrap(text: string, start: number, end: number): boolean {
  const before = start === 0 ? " " : text[start - 1]!;
  const after = end >= text.length ? " " : text[end]!;
  const inner = text.slice(start + 1, end - 1);
  return EDGE.test(before) && EDGE.test(after) && inner.trim() === inner && inner.length > 0;
}

function render(text: string, keyBase: string, depth = 0): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    const raw = m[0];
    const end = start + raw.length;
    const key = `${keyBase}-${n++}`;
    let node: React.ReactNode = null;
    if (m[1]) node = <code key={key} className="rounded bg-black/5 px-1 font-mono text-[0.92em] dark:bg-white/10">{raw.slice(3, -3)}</code>;
    else if (m[2] || m[3]) {
      const href = m[2] ? raw : `https://${raw}`;
      node = <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-[var(--wa-link)] underline-offset-2 hover:underline">{raw}</a>;
    } else if (depth < 3 && canWrap(text, start, end)) {
      const inner = render(raw.slice(1, -1), key, depth + 1);
      node = m[4] ? <strong key={key}>{inner}</strong> : m[5] ? <em key={key}>{inner}</em> : <s key={key}>{inner}</s>;
    }
    if (!node) continue;
    if (start > last) out.push(text.slice(last, start));
    out.push(node);
    last = end;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function WaText({ text }: { text: string }) {
  return <>{render(text, "t")}</>;
}

/** Mensagem só com emojis (até 3): o WhatsApp mostra maior e sem balão de texto comum. */
export function isJumboEmoji(text: string | null): boolean {
  if (!text) return false;
  const t = text.trim();
  if (!t || t.length > 24) return false;
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? [...new Intl.Segmenter("pt-BR", { granularity: "grapheme" }).segment(t)].map((s) => s.segment).filter((s) => s.trim()) : [];
  return seg.length > 0 && seg.length <= 3 && seg.every((g) => /\p{Extended_Pictographic}/u.test(g));
}
