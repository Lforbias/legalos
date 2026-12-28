import Link from "next/link";
import { cache } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { dateToYmd, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { activityTypes } from "@/modules/agenda/activity-types";
import { NewActivityDialog } from "@/modules/agenda/new-activity-dialog";
import { DEADLINE_STATUS_LABEL } from "@/modules/deadlines/schemas";
import { DUE_BADGE, deadlineDue, dueText, STATUS_TONE, taskOverdueText } from "@/modules/deadlines/tone";
import { TASK_STATUS_LABEL } from "@/modules/tasks/schemas";
import { can, type TenantContext } from "@/server/context";
import { getCase } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { listActivities } from "@/server/services/activity.service";
import { listDeadlinesForCase } from "@/server/services/deadline.service";
import { listTasksForCase } from "@/server/services/task.service";
import { listTaskLabels } from "@/server/services/task-extras.service";

/** "Nova atividade" no topo do processo, já ligada a ele. */
export async function CaseNewActivity({ ctx, caseId }: { ctx: TenantContext; caseId: string }) {
  const types = activityTypes(ctx);
  if (!types.length) return null;
  const [kase, members] = await Promise.all([getCase(ctx, caseId), listActiveMembers(ctx)]);
  const labels = can(ctx, "tasks:read") ? await listTaskLabels(ctx) : [];
  const client = kase.parties.find((p) => p.isOurClient && p.client && !p.client.deletedAt)?.client ?? null;
  return (
    <NewActivityDialog
      types={types}
      kase={{ id: kase.id, title: kase.title, number: kase.number }}
      client={client ? { id: client.id, name: client.name } : null}
      members={members.map((m) => ({ id: m.id, name: m.name }))}
      labels={labels}
      userId={ctx.userId}
      today={todayYmd(ctx.timezone)}
    />
  );
}

/** O que está em aberto no processo, conforme a permissão de quem vê. */
const casePending = cache(async (ctx: TenantContext, caseId: string) => {
  const canDeadlines = can(ctx, "deadlines:read");
  const canTasks = can(ctx, "tasks:read");
  if (!canDeadlines && !canTasks) return null;
  const [deadlines, tasks] = await Promise.all([
    canDeadlines ? listDeadlinesForCase(ctx, caseId) : null,
    canTasks ? listTasksForCase(ctx, caseId) : null,
  ]);
  const events = (await listActivities(ctx, { caseId, types: ["HEARING", "EVENT"], limit: 100 })).items;
  const openDeadlines = (deadlines?.items ?? []).filter((d) => d.status === "DRAFT" || d.status === "VALIDATED");
  const openTasks = (tasks?.items ?? []).filter((t) => t.status !== "DONE" && t.status !== "CANCELED");
  return { openDeadlines, openTasks, events };
});

/** Próximo passo do processo: o item em aberto com a data mais antiga (o atrasado vem primeiro); sem data fica por último. */
export async function caseNextStep(ctx: TenantContext, caseId: string): Promise<{ kind: string; title: string; href: string; date: string | null; time: string | null } | null | undefined> {
  const pending = await casePending(ctx, caseId);
  if (!pending) return undefined;
  const steps = [
    ...pending.openDeadlines.map((d) => ({ kind: d.status === "DRAFT" ? "Prazo (a validar)" : "Prazo", title: d.title, href: `/prazos/${d.id}`, date: dateToYmd(d.dueDate) as string | null, time: null as string | null })),
    ...pending.events.map((e) => ({ kind: e.hearing ? "Audiência" : "Evento", title: e.title, href: e.href, date: e.date || null, time: e.time || null })),
    ...pending.openTasks.map((t) => ({ kind: "Tarefa", title: t.title, href: `/tarefas/${t.id}`, date: t.dueDate ? dateToYmd(t.dueDate) : null, time: null })),
  ];
  return steps.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"))[0] ?? null;
}

/** Prazos e tarefas ainda em aberto do processo, num bloco só. */
export async function CasePendingCard({ ctx, caseId, tz }: { ctx: TenantContext; caseId: string; tz: string }) {
  const pending = await casePending(ctx, caseId);
  if (!pending) return null;
  const { openDeadlines, openTasks, events } = pending;
  return (
    <Card>
      <CardHeader
        title="Próximas atividades"
        description="Prazos, tarefas, audiências e eventos a concluir. Prazo em rascunho ainda precisa de validação."
      />
      <CardBody>
        {openDeadlines.length + openTasks.length + events.length === 0 ? <p className="text-sm text-muted">Nada pendente neste processo.</p> : (
          <ul className="divide-y divide-border" data-testid="case-pending">
            {openDeadlines.map((d) => {
              const due = dateToYmd(d.dueDate);
              const st = deadlineDue(due, d.status, tz);
              return (
                <li key={d.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <Badge tone="danger">Prazo</Badge>
                  <Link href={`/prazos/${d.id}`} className="font-medium hover:underline">{d.title}</Link>
                  <Badge tone={DUE_BADGE[st.state]}>{formatYmd(due)}</Badge>
                  <Badge tone={STATUS_TONE[d.status]}>{DEADLINE_STATUS_LABEL[d.status]}</Badge>
                  {dueText(st.state, st.days) ? <span className="text-xs text-muted">{dueText(st.state, st.days)}</span> : null}
                  <span className="text-xs text-muted">· {d.responsibleName ?? "Sem responsável"}</span>
                </li>
              );
            })}
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Badge tone="info">{e.hearing ? "Audiência" : "Evento"}</Badge>
                <Link href={e.href} className="font-medium hover:underline">{e.title}</Link>
                {e.date ? <span className="text-xs text-muted">{formatYmd(e.date)}{e.time ? `, ${e.time}` : ""}</span> : null}
                {e.assigneeName ? <span className="text-xs text-muted">· {e.assigneeName}</span> : null}
              </li>
            ))}
            {openTasks.map((t) => {
              const due = t.dueDate ? dateToYmd(t.dueDate) : null;
              const late = due ? taskOverdueText(due, tz) : null;
              return (
              <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <Badge tone="info">Tarefa</Badge>
                <Link href={`/tarefas/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
                <Badge>{TASK_STATUS_LABEL[t.status]}</Badge>
                {late ? <Badge tone="danger">{late}</Badge> : due ? <span className="text-xs text-muted">{formatYmd(due)}</span> : null}
                {t.assigneeName ? <span className="text-xs text-muted">· {t.assigneeName}</span> : null}
              </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
