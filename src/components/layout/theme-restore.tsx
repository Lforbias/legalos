"use client";

import * as React from "react";

/** Na página de erro o React refaz o <html> com o tema claro e o script de entrada não roda de novo: reaplica o tema salvo. */
export function ThemeRestore() {
  React.useEffect(() => {
    let saved = "light";
    try {
      saved = window.localStorage.getItem("lo-theme") || "light";
    } catch {
      return;
    }
    const dark = saved === "system" ? !window.matchMedia("(prefers-color-scheme: light)").matches : saved !== "light";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  });
  return null;
}
