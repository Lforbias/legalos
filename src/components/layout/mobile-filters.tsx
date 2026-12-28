"use client";

import * as React from "react";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";

/** No celular os campos ficam atrás de um botão "Filtros"; na tela larga aparecem sempre, na grade do pai. */
export function MobileFilters({ activeCount = 0, children }: { activeCount?: number; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="secondary" className="sm:hidden" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <SlidersHorizontal className="h-4 w-4" aria-hidden />
        Filtros{activeCount > 0 ? ` (${activeCount})` : ""}
      </Button>
      <div className={open ? "contents" : "hidden sm:contents"}>{children}</div>
    </>
  );
}
