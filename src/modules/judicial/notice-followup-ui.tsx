"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardBody } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import type { ActionState } from "@/lib/validation/common";
import type { NoticeFollowup } from "@/server/services/notice-followup.service";
import { setEscalationDaysAction } from "./notice-followup-actions";

export function NoticeFollowupCard({ data, canAdmin }: { data: NoticeFollowup; canAdmin: boolean }) {
  const [state, action, pending] = React.useActionState(setEscalationDaysAction, { ok: false } as ActionState);
  return (
    <Card className="mb-4">
      <CardBody>
        <p className="text-sm font-medium">Fechamento do dia: recebidas {data.received}, tratadas {data.treated}, faltam {data.pending}</p>
        <p className="mt-1 text-xs text-muted">Tratada é a publicação com prazo, tarefa ou compromisso criado, ou marcada como tratada ou descartada.</p>
        {data.stalledTotal ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-sm font-medium text-warning">{data.stalledTotal} parada(s) há mais de {data.limitDays} dia(s) útil(eis)</summary>
            <ul className="mt-2 space-y-1 text-sm">
              {data.stalled.map((n) => (
                <li key={n.id}>
                  <Link href={`/escritorio/juridico/publicacoes/${n.id}`} className="text-primary-text hover:underline">{n.caseNumber ?? n.caseTitle ?? "Sem processo"}: {n.title}</Link>
                  <span className="text-muted"> · chegou {formatYmd(n.arrivedOn)} · {n.responsible ?? "sem responsável"}</span>
                </li>
              ))}
            </ul>
            {data.stalledTotal > data.stalled.length ? <p className="mt-1 text-xs text-muted">Mostrando as {data.stalled.length} mais antigas.</p> : null}
          </details>
        ) : null}
        {canAdmin ? (
          <form action={action} className="mt-3 flex flex-wrap items-center gap-2 text-sm print:hidden">
            <label className="flex items-center gap-2">Avisar a administração após
              <input type="number" name="dias" min={0} max={30} required key={data.limitDays} defaultValue={data.limitDays} className="w-20 rounded-lg border border-border bg-surface px-2 py-1" />
              dia(s) útil(eis)
            </label>
            <button type="submit" disabled={pending} className="rounded-lg border border-border px-3 py-1 hover:bg-surface-2 disabled:opacity-60">Salvar</button>
            <span className="text-xs text-muted">0 desliga a cobrança.</span>
            {state.message ? <span role="status" className="text-xs">{state.message}</span> : null}
          </form>
        ) : null}
      </CardBody>
    </Card>
  );
}
