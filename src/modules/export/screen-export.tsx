import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PrintButton } from "./print-button";

/** Par de botões das telas com tabela: Exportar Excel e Imprimir/PDF. */
export function ScreenExport({ params }: { params: Record<string, string> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2 print:hidden">
      <a href={`/api/financeiro/planilha?${new URLSearchParams(params)}`} className={cn(buttonVariants({ variant: "secondary" }), "gap-2")}>
        <Download className="h-4 w-4" aria-hidden /> Exportar Excel
      </a>
      <PrintButton />
    </span>
  );
}
