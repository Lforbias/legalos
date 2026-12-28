"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { NewActivityDialog, type ActivityData } from "@/modules/agenda/new-activity-dialog";
import { safeAction } from "@/lib/safe-action";
import { markEventSeenAction } from "./actions";

/** O que resolver no próprio alerta de andamento: criar prazo ou tarefa já ligados ao processo, ou tirar da lista. */
export function EventAlertActions({ eventId, eventTitle, data }: { eventId: string; eventTitle: string; data: Omit<ActivityData, "title"> }) {
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <span className="flex flex-wrap items-center gap-2">
      {data.types.includes("prazo") ? <NewActivityDialog {...data} types={["prazo"]} title={eventTitle.slice(0, 200)} label="Criar prazo" size="sm" variant="secondary" /> : null}
      {data.types.includes("tarefa") ? <NewActivityDialog {...data} types={["tarefa"]} title={`Providência: ${eventTitle}`.slice(0, 200)} label="Criar tarefa" size="sm" variant="secondary" /> : null}
      <Button
        size="sm"
        variant="secondary"
        loading={pending}
        title="Tira este andamento da sua lista de alertas. Ele continua no processo."
        onClick={() => start(async () => {
          setError(null);
          const r = await safeAction(() => markEventSeenAction(eventId));
          if (!r.ok) setError(r.message ?? "Não foi possível concluir.");
        })}
      >
        Já vi
      </Button>
      {error ? <span role="alert" className="text-xs text-danger">{error}</span> : null}
    </span>
  );
}
