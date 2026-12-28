"use client";

import { useConfirm } from "@/components/ui/confirm-action";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useRun } from "@/modules/kanban/use-run";
import { deleteCalcAction } from "./actions";

export function DeleteCalcButton({ id }: { id: string }) {
  const router = useRouter();
  const { run, pending, error } = useRun();
  const confirm = useConfirm();
  return (
    <span className="inline-flex items-center gap-2">
      <Button variant="ghost" loading={pending} onClick={async () => { if (await confirm.ask("Excluir este cálculo salvo?", "Excluir cálculo")) run(() => deleteCalcAction(id), undefined, () => router.push("/calculos")); }}>Excluir</Button>
      {confirm.dialog}
      {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
    </span>
  );
}
