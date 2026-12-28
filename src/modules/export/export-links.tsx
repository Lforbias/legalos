import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Filtros da tela em query string; `tipo` da tela vira `classe` (o `tipo` do link é a lista exportada). */
export function exportQuery(filters: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) q.set(k === "tipo" ? "classe" : k, v);
  const s = q.toString();
  return s ? `&${s}` : "";
}

/** Botões de exportação das listas: Excel (.xlsx) e CSV. A permissão é conferida no servidor ao baixar. */
export function ExportLinks({ kind, filters = {}, count }: { kind: "clientes" | "processos" | "tarefas" | "lancamentos"; filters?: Record<string, string | undefined>; count?: number }) {
  const query = exportQuery(filters);
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid={`export-${kind}`}>
      <a href={`/api/export?tipo=${kind}${query}`} className={cn(buttonVariants({ variant: "secondary" }), "gap-2")}>
        <Download className="h-4 w-4" aria-hidden /> {query ? `Exportar ${count === 1 ? "1 item filtrado" : `${count ?? ""} itens filtrados`}` : "Exportar Excel"}
      </a>
      <a href={`/api/export?tipo=${kind}&formato=csv${query}`} className={buttonVariants({ variant: "secondary" })}>{query ? "CSV filtrado" : "Exportar CSV"}</a>
      {query ? <a href={`/api/export?tipo=${kind}`} className={buttonVariants({ variant: "ghost" })}>Exportar tudo</a> : null}
    </span>
  );
}
