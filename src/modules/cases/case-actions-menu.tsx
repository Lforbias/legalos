"use client";

import Link from "next/link";
import { Download, MoreHorizontal, StickyNote, Upload, Users } from "lucide-react";
import { Menu } from "@/components/ui/menu";

const itemClass = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-fg transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none";

export function CaseActionsMenu({ canWrite, exportFilters = "", total = 0 }: { canWrite: boolean; /** Filtros da lista (`&a=b`), para exportar só o que está na tela. */ exportFilters?: string; total?: number }) {
  return (
    <Menu
      label="Mais ações de processos"
      trigger={<span className="flex h-9 items-center gap-2 px-3 text-sm"><MoreHorizontal className="h-4 w-4" aria-hidden /> Ações</span>}
    >
      {(close) => (
        <>
          <Link href="/partes" role="menuitem" onClick={close} className={itemClass}>
            <Users className="h-4 w-4 text-muted" aria-hidden /> Cadastro de partes
          </Link>
          {canWrite ? (
            <>
              <Link href="/processos/importar" role="menuitem" onClick={close} className={itemClass}>
                <Upload className="h-4 w-4 text-muted" aria-hidden /> Importar por número
              </Link>
              <Link href="/processos/nota-em-lote" role="menuitem" onClick={close} className={itemClass}>
                <StickyNote className="h-4 w-4 text-muted" aria-hidden /> Nota em lote
              </Link>
            </>
          ) : null}
          <div role="separator" className="my-1 border-t border-border" />
          <a href={`/api/export?tipo=processos${exportFilters}`} role="menuitem" onClick={close} className={itemClass}>
            <Download className="h-4 w-4 text-muted" aria-hidden /> {exportFilters ? `Exportar ${total} filtrado(s) (Excel)` : "Exportar Excel"}
          </a>
          <a href={`/api/export?tipo=processos&formato=csv${exportFilters}`} role="menuitem" onClick={close} className={itemClass}>
            <Download className="h-4 w-4 text-muted" aria-hidden /> {exportFilters ? "Exportar filtrados (CSV)" : "Exportar CSV"}
          </a>
          {exportFilters ? (
            <a href="/api/export?tipo=processos" role="menuitem" onClick={close} className={itemClass}>
              <Download className="h-4 w-4 text-muted" aria-hidden /> Exportar tudo (Excel)
            </a>
          ) : null}
        </>
      )}
    </Menu>
  );
}
