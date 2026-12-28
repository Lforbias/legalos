"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import type * as React from "react";
import { ConfirmAction } from "@/components/ui/confirm-action";
import { archiveClientAction } from "./actions";

export function ArchiveClientButton({ clientId, clientName, compact = false, redirectToList = true, openRef }: { clientId: string; clientName?: string; compact?: boolean; redirectToList?: boolean; openRef?: React.Ref<() => void> }) {
  const router = useRouter();
  return (
    <ConfirmAction
      openRef={openRef}
      label={compact ? "Excluir" : "Excluir cliente"}
      confirmLabel="Excluir da lista"
      description={`O cadastro${clientName ? ` de ${clientName}` : ""} será ocultado das listas e ficará registrado na auditoria. O histórico jurídico é preservado. Clientes com processos em andamento ou suspensos não podem ser excluídos.`}
      icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
      size={compact ? "sm" : "md"}
      action={() => archiveClientAction(clientId)}
      onDone={() => {
        if (redirectToList) router.replace("/clientes");
        router.refresh();
      }}
    />
  );
}
