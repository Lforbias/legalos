"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { generateDocumentPdfAction } from "./actions";
import { safeAction } from "@/lib/safe-action";

/** Word gerado de modelo → PDF (a assinatura só aceita PDF). Abre o PDF para conferir antes de enviar. */
export function GeneratePdfButton({ documentId }: { documentId: string }) {
  const router = useRouter();
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button loading={pending} onClick={() => start(async () => {
        setError(null);
        const r = await safeAction(() => generateDocumentPdfAction(documentId));
        if (r.ok && r.data) router.push(`/documentos/${r.data.id}`);
        else setError(r.message ?? "Não foi possível gerar o PDF.");
      })}>Gerar PDF para assinar</Button>
      {error ? <Alert tone="error">{error}</Alert> : null}
    </div>
  );
}
