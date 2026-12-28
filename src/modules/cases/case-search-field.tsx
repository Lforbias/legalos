"use client";

import * as React from "react";
import { CasePicker } from "./case-picker";

/**
 * Campo de processo com busca (nome ou número), no lugar das listas fixas de 200 processos.
 * Controlado por `value`/`onChange`; com `name`, também vai num campo oculto para formulários sem estado.
 */
export function CaseSearchField({ id, value, onChange, initialLabel = "", name, invalid, disabled }: {
  id: string;
  value: string;
  onChange: (caseId: string) => void;
  initialLabel?: string;
  name?: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const [label, setLabel] = React.useState(initialLabel);
  return (
    <>
      <CasePicker id={id} value={value} label={label} invalid={invalid} disabled={disabled} onChange={(v, l) => { setLabel(l); onChange(v); }} />
      {name ? <input type="hidden" name={name} value={value} /> : null}
    </>
  );
}

export const caseLabelOf = (cases: { id: string; title?: string; number?: string | null; label?: string }[], id: string) => {
  const c = cases.find((x) => x.id === id);
  return c ? (c.label ?? `${c.title ?? "Processo"}${c.number ? ` (${c.number})` : ""}`) : id ? "Processo selecionado" : "";
};
