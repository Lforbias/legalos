import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { product } from "@/config/product";

/** Moldura da prévia: faixa fixa "Prévia" e o cabeçalho/rodapé que o cliente veria. */
export function PortalPreviewFrame({ organizationName, client, children }: { organizationName: string; client: { id: string; name: string }; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div role="status" className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning-bg px-4 py-2 text-sm text-warning">
        <span><strong>Prévia</strong> · o que {client.name} vê no portal. Somente leitura: nada é enviado nem marcado como lido.</span>
        <Link href={`/clientes/${client.id}`} className="font-medium underline">Sair da prévia</Link>
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="border-b border-border bg-surface px-4 py-3 text-sm font-semibold">{organizationName} <span className="font-normal text-muted">· Portal do cliente</span></div>
        <div className="px-4 py-6">{children}</div>
        <div className="border-t border-border px-4 py-3 text-center text-xs text-muted">{product.name} · As informações exibidas são as que o escritório escolheu compartilhar com você.</div>
      </div>
    </div>
  );
}

export function PreviewWithheld({ count }: { count: number }) {
  return count > 0 ? <Alert tone="warning">{count === 1 ? "1 item que o cliente vê está oculto" : `${count} itens que o cliente vê estão ocultos`} nesta prévia porque pertence{count === 1 ? "" : "m"} a processo sigiloso do qual você não participa.</Alert> : null;
}
