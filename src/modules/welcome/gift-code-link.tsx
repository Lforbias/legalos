"use client";

import * as React from "react";

const KEY = "legalos.codigo-presente";
const VALID = /^[A-Z0-9-]{6,50}$/;

/** Guarda o código do link até o cadastro chegar na etapa de ativação (mesmo aparelho). */
export function GiftCodeLink({ code }: { code: string }) {
  const value = code.trim().toUpperCase();
  const ok = VALID.test(value);
  React.useEffect(() => {
    if (ok) try { localStorage.setItem(KEY, value); } catch { /* sem armazenamento: a pessoa digita */ }
  }, [ok, value]);
  return ok ? <p role="status" className="mb-4 rounded-md border border-border p-3 text-sm">Código-presente <strong className="font-mono">{value}</strong> guardado. Ele aparece preenchido na etapa de ativação.</p> : null;
}

export function readStoredGiftCode(): string | null {
  try { const v = localStorage.getItem(KEY); return v && VALID.test(v) ? v : null; } catch { return null; }
}
export function clearStoredGiftCode() {
  try { localStorage.removeItem(KEY); } catch { /* nada a limpar */ }
}
