"use client";

import * as React from "react";

/**
 * Janela modal com <dialog> nativo: o foco vai para dentro, o Tab não escapa, Esc e o clique fora fecham e o foco volta
 * para quem abriu. Monte só quando estiver aberta.
 */
export function ModalDialog({ label, onClose, className, children }: { label: string; onClose: () => void; className: string; children: React.ReactNode }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => {
    const dialog = ref.current;
    const prev = document.activeElement as HTMLElement | null;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      dialog?.close();
      prev?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      aria-modal="true"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className={className}
    >
      {children}
    </dialog>
  );
}
