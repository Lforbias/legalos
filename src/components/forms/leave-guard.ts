"use client";

import * as React from "react";
import { buttonVariants } from "@/components/ui/button";
import { isLeavingClick } from "./leaving-click";

/**
 * "Sair sem salvar?" para formulários com dados não salvos: links (menu), recarregar/fechar a aba, o Voltar do
 * navegador (onde há a Navigation API) e o botão Cancelar (via `confirmLeave`).
 */
const guards = new Set<() => boolean>();
let bypass = false;
let asking: Promise<boolean> | null = null;

const LEAVE_TEXT = { title: "Sair sem salvar?", body: "O que você preencheu ainda não foi salvo.", stay: "Continuar preenchendo", leave: "Sair sem salvar" };
const DISCARD_TEXT = { title: "Descartar o que você digitou?", body: "O que você preencheu nesta janela não foi salvo.", stay: "Continuar editando", leave: "Descartar" };

const dirty = () => !bypass && [...guards].some((g) => g());

function ask(text = LEAVE_TEXT): Promise<boolean> {
  asking ??= new Promise<boolean>((resolve) => {
    const d = document.createElement("dialog");
    d.className = "m-auto w-[min(420px,calc(100vw-24px))] rounded-2xl border border-border bg-surface p-5 text-left text-fg shadow-2xl backdrop:bg-black/50";
    d.setAttribute("aria-labelledby", "leave-title");
    d.innerHTML = `<h2 id="leave-title" class="text-lg font-semibold">${text.title}</h2><p class="mt-2 text-sm text-muted">${text.body}</p><form method="dialog" class="mt-4 flex flex-wrap justify-end gap-2"><button value="stay" autofocus class="${buttonVariants({ variant: "primary" })}">${text.stay}</button><button value="leave" class="${buttonVariants({ variant: "secondary" })}">${text.leave}</button></form>`;
    d.addEventListener("close", () => {
      d.remove();
      asking = null;
      resolve(d.returnValue === "leave");
    });
    document.body.appendChild(d);
    d.showModal();
  });
  return asking;
}

function leave(go: () => void) {
  bypass = true;
  go();
  setTimeout(() => (bypass = false), 1000);
}

/** Para botões como Cancelar: só executa `go` depois de confirmar, se houver algo não salvo. */
export function confirmLeave(go: () => void) {
  if (!dirty()) return go();
  void ask().then((ok) => ok && leave(go));
}

/** Para janelas sobre a página: pergunta antes de fechar se algo foi digitado nela. */
export function confirmDiscard(typed: boolean, go: () => void) {
  // bypass: a pessoa já confirmou no botão Cancelar do formulário
  if (!typed || bypass) return go();
  void ask(DISCARD_TEXT).then((ok) => ok && leave(go));
}

function onClick(e: MouseEvent) {
  if (!dirty()) return;
  const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || a.hasAttribute("data-leave-ok")) return;
  if (!isLeavingClick({ button: e.button, modified: e.metaKey || e.ctrlKey || e.shiftKey || e.altKey, href: a.href, target: a.target, download: a.hasAttribute("download"), current: location.href })) return;
  e.preventDefault();
  e.stopPropagation();
  void ask().then((ok) => ok && leave(() => (a.isConnected ? a.click() : location.assign(a.href))));
}

function onUnload(e: BeforeUnloadEvent) {
  if (!dirty()) return;
  e.preventDefault();
  e.returnValue = "";
}

type NavEvent = Event & { navigationType: string; destination: { key: string } };
const navigationApi = () => (window as unknown as { navigation?: EventTarget & { traverseTo(key: string): unknown } }).navigation;

function onTraverse(event: Event) {
  const e = event as NavEvent;
  if (e.navigationType !== "traverse" || !e.cancelable || !dirty()) return;
  e.preventDefault();
  const { key } = e.destination;
  void ask().then((ok) => ok && leave(() => void navigationApi()?.traverseTo(key)));
}

export function useLeaveGuard(isDirty: () => boolean) {
  const ref = React.useRef(isDirty);
  React.useEffect(() => {
    ref.current = isDirty;
  });
  React.useEffect(() => {
    const guard = () => ref.current();
    if (!guards.size) {
      window.addEventListener("click", onClick, true);
      window.addEventListener("beforeunload", onUnload);
      navigationApi()?.addEventListener("navigate", onTraverse);
    }
    guards.add(guard);
    return () => {
      guards.delete(guard);
      if (guards.size) return;
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
      navigationApi()?.removeEventListener("navigate", onTraverse);
    };
  }, []);
}
