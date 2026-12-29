"use client";

import { useRouter } from "next/navigation";
import * as React from "react";

/** Cartão recolhido das configurações. Guarda o próprio estado: router.refresh() não o fecha. Abre sozinho se o #endereço aponta para ele. */
export function Dobra({ id, title, resumo, badge, abrir, children }: { id: string; title: string; resumo?: string; badge?: React.ReactNode; abrir?: boolean; children: React.ReactNode }) {
  const ref = React.useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = React.useState(!!abrir);
  React.useEffect(() => {
    const ver = () => {
      const h = location.hash.slice(1), el = ref.current;
      if (!h || !el) return;
      const alvo = el.id === h ? el : el.querySelector(`#${CSS.escape(h)}`);
      if (alvo) { setOpen(true); requestAnimationFrame(() => alvo.scrollIntoView()); }
    };
    ver();
    window.addEventListener("hashchange", ver);
    return () => window.removeEventListener("hashchange", ver);
  }, []);
  return (
    // onToggle sobe dos <details> de dentro: só o próprio interessa
    <details ref={ref} id={id} open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }} className="scroll-mt-5 rounded-xl border border-border/60 bg-surface">
      <summary className="cursor-pointer rounded-xl px-5 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
        <div className="inline-flex w-[calc(100%-1.5rem)] flex-wrap items-start justify-between gap-3 align-top">
          <div className="min-w-0 flex-1 basis-56">
            <h2 className="text-[17px] font-semibold tracking-[-0.025em]">{title}</h2>
            {resumo ? <p className="mt-0.5 text-xs text-muted">{resumo}</p> : null}
          </div>
          {badge}
        </div>
      </summary>
      <div className="space-y-3 border-t border-border/70 p-5 text-sm">{children}</div>
    </details>
  );
}

const ABA_DO_HASH: Record<string, string> = {
  "chat-conexao": "conexao", "chat-importacao": "conexao",
  "chat-equipe": "equipe", "chat-rotina": "equipe",
  "chat-automacoes": "automaticas", "chat-antigolpe": "automaticas", "documentos-lembrete": "automaticas",
  "chat-conteudo": "prontas", "chat-modelos": "prontas",
  "chat-campanhas": "campanhas",
};

/** Links antigos só com #âncora continuam chegando à aba certa. */
export function HashRedirect({ atual }: { atual: string }) {
  const router = useRouter();
  React.useEffect(() => {
    const ver = () => {
      const aba = ABA_DO_HASH[location.hash.slice(1)];
      if (aba && aba !== atual) router.replace(`?aba=${aba}${location.hash}`);
    };
    ver();
    window.addEventListener("hashchange", ver);
    return () => window.removeEventListener("hashchange", ver);
  }, [atual, router]);
  return null;
}
