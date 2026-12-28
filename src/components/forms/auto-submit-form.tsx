"use client";

import * as React from "react";

/** Formulário de filtros (GET) que filtra sozinho ao escolher numa lista. Texto e datas esperam o Enter ou o botão. */
export function AutoSubmitForm({ children, ...props }: React.FormHTMLAttributes<HTMLFormElement>) {
  return (
    <form {...props} onChange={(e) => { if (e.target instanceof HTMLSelectElement) e.currentTarget.requestSubmit(); }}>
      {children}
    </form>
  );
}
