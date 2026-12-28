"use client";

import * as React from "react";
import Link from "next/link";
import { Card, CardBody } from "@/components/ui/card";
import { formatYmd } from "@/lib/dates/ymd";
import type { ActionState } from "@/lib/validation/common";
import type { NoticeFollowup } from "@/server/services/notice-followup.service";
import { setEscalationDaysAction } from "./notice-followup-actions";
import { plural } from "@/lib/format/plural";

export function NoticeFollowupCard({ data, noOab }: { data: NoticeFollowup; noOab?: boolean }) {
  const n = (v: number) => (noOab && !v ? "—" : v);
  return (
    <Card className="mb-4">
      <CardBody>
        <p className="text-sm font-medium">Fechamento do dia: recebidas {n(data.received)}, tratadas {n(data.treated)}, faltam {n(data.pending)}</p>
        <p className="mt-1 text-xs text-muted">Tratada é a publicação com prazo, tarefa ou compromisso criado, ou marcada como tratada ou descartada.</p>
        {data.stalledTotal ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-sm font-medium text-warning">{data.stalledTotal} {plural(data.stalledTotal, "parada", "paradas")} há mais de {data.limitDays} {plural(data.limitDays, "dia", "dias")} {plural(data.limitDays, "útil", "úteis")}</summary>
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
      </CardBody>
    </Card>
  );
}

/** Ajuste do escritório (fica em Integrações, junto do monitoramento): depois de quantos dias avisar a administração. */
export function EscalationDaysForm({ limitDays }: { limitDays: number }) {
  const [state, action, pending] = React.useActionState(setEscalationDaysAction, { ok: false } as ActionState);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-sm">
      <label className="flex items-center gap-2">Avisar a administração após
        <input type="number" name="dias" min={0} max={30} required key={limitDays} defaultValue={limitDays} className="w-20 rounded-lg border border-border bg-surface px-2 py-1" />
        dia(s) {plural(limitDays, "útil", "úteis")}
      </label>
      <button type="submit" disabled={pending} className="rounded-lg border border-border px-3 py-1 hover:bg-surface-2 disabled:opacity-60">Salvar</button>
      <span className="text-xs text-muted">Publicação parada sem tratar. 0 desliga a cobrança.</span>
      {state.message ? <span role="status" className="text-xs">{state.message}</span> : null}
    </form>
  );
}
