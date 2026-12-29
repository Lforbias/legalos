import { AccessDenied } from "@/components/layout/access-denied";
import { PrintButton } from "@/modules/export/print-button";
import { can, type TenantContext } from "@/server/context";
import { routineOverview, runHistory } from "@/server/services/manager-routine.service";
import { CopyReport, Postpone, Returns } from "./routine-ui";

const box = "rounded-xl border border-border bg-surface p-5";
const STATUS: Record<string, string> = { RUNNING: "em andamento", DONE: "concluída", PARTIAL: "concluída com falhas", FAILED: "interrompida" };

export async function RoutineTab({ ctx }: { ctx: TenantContext }) {
  // dailyManagerReport exige também tasks:read.
  if (!can(ctx, "whatsapp:manage") || !can(ctx, "whatsapp:read") || !can(ctx, "tasks:read")) return <AccessDenied />;
  const [o, history] = await Promise.all([routineOverview(ctx), runHistory(ctx)]);
  const canWrite = can(ctx, "whatsapp:write");
  return (
    <div className="space-y-5">
      <section className={`${box} space-y-3`} aria-label="Relatório do dia">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <h2 className="font-semibold">Relatório do dia</h2>
          <div className="flex gap-2"><CopyReport text={o.text} /><PrintButton /></div>
        </div>
        <p className="text-xs text-muted print:hidden">Contém nomes de clientes: cuidado ao colar fora do sistema.</p>
        <pre className="whitespace-pre-wrap break-words font-sans text-sm">{o.text}</pre>
      </section>
      <Returns returns={o.returns} canWrite={canWrite} />
      {canWrite && <Postpone pendingItems={o.pending} members={o.members} today={o.today} userId={ctx.userId} />}
      <section className={`${box} print:hidden`} aria-label="Histórico das rodadas">
        <h2 className="mb-2 font-semibold">Histórico das rodadas (30 dias)</h2>
        {!history.length && <p className="text-sm text-muted">Nenhuma rodada no período.</p>}
        <div className="divide-y divide-border">{history.map((r) => (
          <details key={r.id} className="py-2 text-sm">
            <summary className="cursor-pointer">
              {r.startedAt} · {STATUS[r.status] ?? r.status} · {r.analyzed} de {r.total} conversas analisadas{r.failed ? ` · ${r.failed} com falha` : ""} · {r.items.length} pendência(s) do escritório, {r.resolved} resolvida(s)
            </summary>
            {r.error && <p className="mt-1 text-danger">{r.error}</p>}
            {r.items.length ? (
              <ul className="mt-2 space-y-1 text-muted">{r.items.map((i) => <li key={i.id}>{i.name}{i.date ? ` · data ${i.date}` : ""}{i.resolved ? " · resolvida" : ""}</li>)}</ul>
            ) : <p className="mt-2 text-muted">Nenhuma pendência do escritório apontada nesta rodada.</p>}
          </details>
        ))}</div>
      </section>
    </div>
  );
}
