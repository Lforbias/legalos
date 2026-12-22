import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { isYmd, todayYmd } from "@/lib/dates/ymd";
import { cn } from "@/lib/utils";
import { EMPTY_EVENT, EVENT_KINDS } from "@/modules/agenda/schemas";
import { EventForm } from "@/modules/agenda/event-form";
import { DeadlineForm } from "@/modules/deadlines/deadline-form";
import { EMPTY_DEADLINE } from "@/modules/deadlines/schemas";
import { EMPTY_TASK } from "@/modules/tasks/schemas";
import { TaskForm } from "@/modules/tasks/task-form";
import { can } from "@/server/context";
import { listCaseOptions } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Nova atividade" };

const TYPES = [
  { value: "tarefa", label: "Tarefa" },
  { value: "prazo", label: "Prazo" },
  { value: "audiencia", label: "Audiência" },
  { value: "evento", label: "Evento" },
] as const;
type Type = (typeof TYPES)[number]["value"];

/** Criação única da Agenda: escolhe o tipo e usa o formulário (e as regras) de cada um. */
export default async function NewActivityPage({ searchParams }: { searchParams: Promise<{ tipo?: string; data?: string; processo?: string }> }) {
  const { ctx } = await requireTenant();
  const canEvent = can(ctx, "deadlines:write") || can(ctx, "tasks:write");
  const allowed: Record<Type, boolean> = {
    tarefa: can(ctx, "tasks:write"),
    prazo: can(ctx, "deadlines:write") && can(ctx, "cases:read"),
    audiencia: canEvent,
    evento: canEvent,
  };
  const types = TYPES.filter((t) => allowed[t.value]);
  if (!types.length) return <AccessDenied />;
  const sp = await searchParams;
  const type = (types.find((t) => t.value === sp.tipo) ?? types[0]!).value;
  const [members, cases, labels] = await Promise.all([listActiveMembers(ctx), can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([]), can(ctx, "tasks:read") ? listTaskLabels(ctx) : Promise.resolve([])]);
  const today = todayYmd(ctx.timezone);
  const date = sp.data && isYmd(sp.data) ? sp.data : "";
  const caseId = cases.some((c) => c.id === sp.processo) ? (sp.processo as string) : "";
  const client = cases.find((c) => c.id === caseId)?.client;
  const names = members.map((m) => ({ id: m.id, name: m.name }));
  const href = (value: Type) => `/agenda/novo?${new URLSearchParams({ tipo: value, ...(date ? { data: date } : {}), ...(caseId ? { processo: caseId } : {}) })}`;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title="Nova atividade" />
      <nav aria-label="Tipo de atividade" className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-surface p-1">
        {types.map((t) => <Link key={t.value} href={href(t.value)} replace aria-current={type === t.value ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary", type === t.value ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{t.label}</Link>)}
      </nav>
      {type === "tarefa" ? (
        <TaskForm initial={{ ...EMPTY_TASK, caseId, clientId: client?.id ?? "", assigneeId: ctx.userId, dueDate: date }} initialClientLabel={client?.name} members={members} cases={cases} labels={labels} />
      ) : type === "prazo" ? (
        // a data de hoje é o padrão do calendário, não uma escolha: não vira data fatal sozinha
        <DeadlineForm initial={{ ...EMPTY_DEADLINE, caseId, responsibleId: ctx.userId, dueDate: date === today ? "" : date }} members={members} cases={cases} />
      ) : (
        // key: trocar entre Audiência e Evento recomeça o formulário com o tipo certo
        <EventForm
          key={type}
          kinds={type === "audiencia" ? ["HEARING"] : EVENT_KINDS.filter((k) => k !== "HEARING")}
          initial={{ ...EMPTY_EVENT, kind: type === "audiencia" ? "HEARING" : "MEETING", date: date || today, caseId, clientId: client?.id ?? "" }}
          initialClientLabel={client?.name}
          cases={cases}
          members={names}
        />
      )}
    </div>
  );
}
