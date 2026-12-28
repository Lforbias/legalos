"use client";

import * as React from "react";

const EVENT = "legalos:flash";

/** Aviso curto de sucesso depois de salvar; sobrevive à troca de página porque o <FlashHost/> fica no layout. */
export function flash(message: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: message }));
}

export function FlashHost() {
  const [message, setMessage] = React.useState<string | null>(null);
  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = (e: Event) => {
      clearTimeout(timer);
      setMessage((e as CustomEvent<string>).detail);
      timer = setTimeout(() => setMessage(null), 4000);
    };
    window.addEventListener(EVENT, show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(EVENT, show);
    };
  }, []);
  // a região fica sempre no DOM para o leitor de tela anunciar a mudança
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex justify-center px-3 print:hidden">
      {message ? <p data-testid="flash" className="rounded-lg border border-success/40 bg-surface px-4 py-2 text-sm font-medium text-success shadow-lg">{message}</p> : null}
    </div>
  );
}
