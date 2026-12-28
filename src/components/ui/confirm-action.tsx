"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/lib/validation/common";

/** Ação destrutiva em duas etapas (sem `window.confirm`): primeiro clique pede confirmação explícita. */
export function ConfirmAction({
  label,
  confirmLabel = "Confirmar",
  description,
  action,
  onDone,
  size = "sm",
  icon,
  trigger: triggerProps,
  openRef,
}: {
  label: string;
  confirmLabel?: string;
  description?: string;
  action: () => Promise<ActionState>;
  onDone?: () => void;
  /** Ajusta o botão que abre a janela (aparência, nome acessível, desativado). */
  trigger?: Pick<React.ComponentProps<typeof Button>, "variant" | "className" | "disabled" | "aria-label">;
  size?: "sm" | "md";
  icon?: React.ReactNode;
  /** Sem botão próprio: quem abre a janela é outro controle (ex.: item de menu). */
  openRef?: React.Ref<() => void>;
}) {
  const [asking, setAsking] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  const titleId = React.useId();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const back = React.useRef<HTMLButtonElement>(null);
  const returnFocus = React.useRef(false);

  // a confirmação troca o botão: o foco acompanha (vai para "Voltar" e, ao desistir, volta a quem abriu)
  React.useEffect(() => {
    if (asking) back.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus();
    }
  }, [asking]);
  const cancel = () => {
    returnFocus.current = true;
    setAsking(false);
  };

  React.useImperativeHandle(openRef, () => () => setAsking(true), []);

  const run = () => {
    setError(null);
    startTransition(async () => {
      try {
        const res = await action();
        if (!res.ok) {
          setError(res.message ?? "Não foi possível concluir a operação.");
          return;
        }
        setAsking(false);
        onDone?.();
      } catch {
        setError("Falha de comunicação com o servidor.");
      }
    });
  };

  if (!asking) {
    if (openRef) return null;
    return (
      <Button ref={trigger} variant="danger" size={size} {...triggerProps} onClick={() => setAsking(true)}>
        {icon}
        {label}
      </Button>
    );
  }
  // Janela central: dentro de tabela ou no fim da ficha o aviso ficava cortado ou fora da vista.
  return (
    <>
      {/* guarda o lugar do botão enquanto a janela está aberta */}
      {openRef ? null : <Button variant={triggerProps?.variant ?? "danger"} size={size} className={`${triggerProps?.className ?? ""} invisible`} aria-hidden tabIndex={-1}>
        {icon}
        {label}
      </Button>}
      <dialog
        ref={openModal}
        aria-labelledby={titleId}
        onCancel={(e) => {
          e.preventDefault();
          if (!pending) cancel();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || pending) return;
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }}
        className="m-auto max-h-[calc(100dvh-24px)] w-[min(420px,calc(100vw-24px))] overflow-y-auto whitespace-normal rounded-2xl border border-border bg-bg p-5 text-left text-fg shadow-2xl backdrop:bg-black/50"
      >
        <div className="flex flex-col gap-3">
          <h2 id={titleId} className="text-base font-semibold">{label}</h2>
          {description ? <p className="text-sm text-muted">{description}</p> : null}
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="danger" size={size} loading={pending} onClick={run}>
              {confirmLabel}
            </Button>
            {/* o foco começa em "Voltar": Enter sem ler não apaga nada */}
            <Button ref={back} variant="ghost" size={size} disabled={pending} onClick={cancel}>
              Voltar
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}

/**
 * Mesma janela de confirmação para quem já cuida do andamento e do erro na própria tela (substitui `window.confirm`):
 * `if (!(await confirm.ask("Excluir?", "Excluir"))) return;` e renderize `{confirm.dialog}`.
 */
export function useConfirm() {
  const [asking, setAsking] = React.useState<{ title: string; confirmLabel: string; description?: string; resolve: (ok: boolean) => void } | null>(null);
  const titleId = React.useId();
  const ask = (title: string, confirmLabel: string, description?: string) => new Promise<boolean>((resolve) => setAsking({ title, confirmLabel, description, resolve }));
  const answer = (ok: boolean) => {
    asking?.resolve(ok);
    setAsking(null);
  };
  const dialog = asking ? (
    <dialog
      ref={openModal}
      aria-labelledby={titleId}
      data-testid="confirm-dialog"
      onCancel={(e) => {
        e.preventDefault();
        answer(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        answer(false);
      }}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(420px,calc(100vw-24px))] overflow-y-auto whitespace-normal rounded-2xl border border-border bg-bg p-5 text-left text-fg shadow-2xl backdrop:bg-black/50"
    >
      <div className="flex flex-col gap-3">
        <h2 id={titleId} className="text-base font-semibold">{asking.title}</h2>
        {asking.description ? <p className="text-sm text-muted">{asking.description}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="danger" size="sm" onClick={() => answer(true)}>{asking.confirmLabel}</Button>
          <Button variant="ghost" size="sm" autoFocus onClick={() => answer(false)}>Voltar</Button>
        </div>
      </div>
    </dialog>
  ) : null;
  return { ask, dialog };
}

function openModal(dialog: HTMLDialogElement | null) {
  if (dialog && !dialog.open) dialog.showModal?.();
}
