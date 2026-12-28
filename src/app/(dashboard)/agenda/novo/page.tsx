import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { isYmd, todayYmd } from "@/lib/dates/ymd";
import { uuidSchema } from "@/lib/validation/common";
import { getClient } from "@/server/services/client.service";
import { cn } from "@/lib/utils";
import { EMPTY_EVENT, EVENT_KINDS, suggestedSlot } from "@/modules/agenda/schemas";
import { EventForm } from "@/modules/agenda/event-form";
import { DeadlineForm } from "@/modules/deadlines/deadline-form";
import { EMPTY_DEADLINE } from "@/modules/deadlines/schemas";
import { EMPTY_TASK } from "@/modules/tasks/schemas";
import { TaskForm } from "@/modules/tasks/task-form";
import { can } from "@/server/context";
import { listCaseOptions } from "@/server/services/case.service";
import { boxV3PreviewEnabled } from "@/lib/box-v3-preview";
import { NotFoundError } from "@/lib/permissions/check";
import { canReadLegalMailInFunc } from "@/server/legalmail-access";
import { resolveSourceNotice } from "@/server/services/notice.service";
import { listActiveMembers } from "@/server/services/members";
import { listTaskLabels } from "@/server/services/task-extras.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Nova atividade" };

const TYPES = [
  { value: "tarefa", label: "Tarefa" },
  { value: "prazo", label: "Prazo" },
  { value: "audiencia", label: "Audiência" },
  { value: "evento", label: "Reunião ou evento" },
] as const;
type Type = (typeof TYPES)[number]["value"];

/** Criação única da Agenda: escolhe o tipo e usa o formulário (e as regras) de cada um. */
export default async function NewActivityPage({ searchParams }: { searchParams: Promise<{ tipo?: string; data?: string; processo?: string; intimacao?: string; titulo?: string; origem?: string; cliente?: string }> }) {
  const { ctx } = await requireTenant();
  const canEvent = can(ctx, "deadlines:write") || can(ctx, "tasks:write");
  const allowed: Record<Type, boolean> = {
    tarefa: can(ctx, "tasks:write"),
    prazo: can(ctx, "deadlines:write") && can(ctx, "cases:read"),
    audiencia: can(ctx, "deadlines:write"),
    evento: canEvent,
  };
  const types = TYPES.filter((t) => allowed[t.value]);
  if (!types.length) return <AccessDenied />;
  const sp = await searchParams;
  const type = (types.find((t) => t.value === sp.tipo) ?? types[0]!).value;
  const [members, cases, labels] = await Promise.all([listActiveMembers(ctx), can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([]), can(ctx, "tasks:read") ? listTaskLabels(ctx) : Promise.resolve([])]);
  const today = todayYmd(ctx.timezone);
  const date = sp.data && isYmd(sp.data) ? sp.data : "";
  // tarefa criada a partir de uma intimação (vinda de /tarefas/nova)
  const fromFunc = sp.origem === "func";
  const canReadNotice = fromFunc ? await canReadLegalMailInFunc(ctx) : can(ctx, "inbox:read") || (boxV3PreviewEnabled() && ctx.permissions.has("inbox:read"));
  const surface = fromFunc ? "func" : boxV3PreviewEnabled() ? "v3" : "legacy";
  const notice = type === "tarefa" && /^[0-9a-f-]{36}$/i.test(sp.intimacao ?? "") && canReadNotice
    ? await resolveSourceNotice(ctx, sp.intimacao, surface).catch((e) => (e instanceof NotFoundError ? undefined : Promise.reject(e)))
    : undefined;
  const wantedCase = sp.processo ?? notice?.caseId;
  const caseId = cases.some((c) => c.id === wantedCase) ? (wantedCase as string) : "";
  const title = sp.titulo?.trim() ? sp.titulo.trim().slice(0, 200) : notice ? `Providência: ${notice.title}`.slice(0, 200) : "";
  // vindo da ficha ("Marcar reunião"): o cliente já chega escolhido
  const wantedClient = !caseId && uuidSchema.safeParse(sp.cliente).success && can(ctx, "clients:read")
    ? await getClient(ctx, sp.cliente!).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)))
    : null;
  const client = cases.find((c) => c.id === caseId)?.client ?? (wantedClient ? { id: wantedClient.id, name: wantedClient.name } : undefined);
  const nowHour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: ctx.timezone }).format(new Date()));
  const names = members.map((m) => ({ id: m.id, name: m.name }));
  const href = (value: Type) => `/agenda/novo?${new URLSearchParams({ tipo: value, ...(date ? { data: date } : {}), ...(caseId ? { processo: caseId } : {}), ...(wantedClient ? { cliente: wantedClient.id } : {}) })}`;

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title="Nova atividade" />
      <nav aria-label="Tipo de atividade" className="inline-flex max-w-full flex-wrap rounded-lg border border-border bg-surface p-1">
        {types.map((t) => <Link key={t.value} href={href(t.value)} replace aria-current={type === t.value ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-primary", type === t.value ? "bg-surface-3 font-medium text-fg" : "text-muted hover:text-fg")}>{t.label}</Link>)}
      </nav>
      {type === "tarefa" ? (
        <TaskForm noticeId={notice?.id} noticeFromFunc={fromFunc} initial={{ ...EMPTY_TASK, caseId, clientId: client?.id ?? "", assigneeId: ctx.userId, dueDate: date, title }} initialClientLabel={client?.name} members={members} cases={cases} labels={labels} />
      ) : type === "prazo" ? (
        // a data de hoje é o padrão do calendário, não uma escolha: não vira data fatal sozinha
        <DeadlineForm initial={{ ...EMPTY_DEADLINE, caseId, responsibleId: ctx.userId, dueDate: date === today ? "" : date }} members={members} cases={cases} />
      ) : (
        // key: trocar entre Audiência e Evento recomeça o formulário com o tipo certo
        <EventForm
          key={type}
          kinds={type === "audiencia" ? ["HEARING"] : EVENT_KINDS.filter((k) => k !== "HEARING")}
          initial={{ ...EMPTY_EVENT, ...suggestedSlot({ date, today, hour: nowHour }), kind: type === "audiencia" ? "HEARING" : "MEETING", caseId, clientId: client?.id ?? "", assigneeId: ctx.userId }}
          initialClientLabel={client?.name}
          cases={cases}
          members={names}
        />
      )}
    </div>
  );
}
