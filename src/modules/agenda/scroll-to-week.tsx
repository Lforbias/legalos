"use client";

import * as React from "react";

/** Abre o mês já na semana de hoje: rola só o que faltar para ela aparecer. */
export function ScrollToCurrentWeek({ id }: { id: string }) {
  React.useEffect(() => {
    document.getElementById(id)?.scrollIntoView({ block: "nearest" });
  }, [id]);
  return null;
}
