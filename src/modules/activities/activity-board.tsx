import { TASK_STATUSES, TASK_STATUS_LABEL } from "@/modules/tasks/schemas";
import type { Activity } from "@/server/services/activity.service";
import { isOverdue } from "@/modules/agenda/calendar";
import { ActivityCard } from "./activity-card";
export function ActivityBoard({ items, today }: { items: Activity[]; today: string }) {
  // em telas menores as colunas quebram em fileiras: o resumo mostra as cinco contagens sem rolar
  return <><nav aria-label="Resumo das colunas" className="flex flex-wrap gap-2 xl:hidden">{TASK_STATUSES.map(status => <a key={status} href={`#coluna-${status}`} className="flex min-h-9 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-xs hover:bg-surface-2">{TASK_STATUS_LABEL[status]}<span className="font-semibold tabular-nums">{items.filter(i => i.status === status).length}</span></a>)}</nav><div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">{TASK_STATUSES.map(status => {
    // atrasados no topo da coluna (a ordenação mantém a ordem de data dentro de cada grupo)
    const rows = items.filter(i => i.status === status).sort((a, b) => Number(isOverdue(b, today)) - Number(isOverdue(a, today)));
    return <section key={status} id={`coluna-${status}`} aria-label={TASK_STATUS_LABEL[status]} className="min-w-0 rounded-lg border border-border bg-surface-2 p-2"><h2 className="mb-3 flex justify-between gap-2 text-sm font-semibold">{TASK_STATUS_LABEL[status]}<span>{rows.length}</span></h2><div className="space-y-2">{rows.map(i => <ActivityCard key={`${i.kind}:${i.id}`} item={i} controls late={isOverdue(i, today)} />)}{!rows.length ? <p className="text-xs text-muted">Nenhuma atividade.</p> : null}</div></section>;
  })}</div></>;
}
