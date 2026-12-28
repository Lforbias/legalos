"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/** Menu suspenso acessível mínimo: abre por clique, foca o primeiro item, anda com as setas,
 * fecha com Esc/Tab/clique fora e devolve o foco ao gatilho. */
export function Menu({
  trigger,
  label,
  children,
  align = "right",
  panelClassName,
}: {
  trigger: React.ReactNode;
  label: string;
  children: (close: () => void) => React.ReactNode;
  align?: "left" | "right";
  panelClassName?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const btn = React.useRef<HTMLButtonElement>(null);
  // devolve o foco ao gatilho antes de o painel sumir: assim uma janela aberta pelo item volta para ele ao fechar
  const close = React.useCallback(() => {
    const panel = document.activeElement?.closest('[role="menu"]');
    (panel?.previousElementSibling as HTMLElement | null)?.focus();
    setOpen(false);
  }, []);
  // em tela estreita o painel não pode sair da janela: desloca o que passar, com 8 px de folga
  const fit = React.useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    panel.style.translate = "";
    const { left, right } = panel.getBoundingClientRect();
    const max = document.documentElement.clientWidth - 8;
    const shift = left < 8 ? 8 - left : right > max ? max - right : 0;
    if (shift) panel.style.translate = `${shift}px`;
  }, []);

  const items = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menu"] :is([role="menuitem"], a[href], button):not([disabled])') ?? []);
  const onArrows = (e: React.KeyboardEvent) => {
    if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const list = items();
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0
      : e.key === "End" ? list.length - 1
      : e.key === "ArrowDown" ? (at + 1) % list.length
      : (at <= 0 ? list.length : at) - 1;
    list[next]!.focus();
  };

  React.useEffect(() => {
    if (!open) return;
    items()[0]?.focus({ preventScroll: true });
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={ref}
      className="relative"
      onKeyDown={onArrows}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={fit}
          role="menu"
          className={cn(
            "lo-pop absolute z-50 mt-2 min-w-56 max-w-[calc(100vw-16px)] rounded-xl border border-border bg-surface p-1.5 shadow-2xl shadow-black/20",
            align === "right" ? "right-0" : "left-0",
            panelClassName,
          )}
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}

export function MenuItem({
  children,
  onClick,
  disabled,
  hint,
  className,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  hint?: string;
  className?: string;
}) {
  return (
    <button
      role="menuitem"
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={hint}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:text-muted disabled:hover:bg-transparent",
        className,
      )}
    >
      {children}
    </button>
  );
}
