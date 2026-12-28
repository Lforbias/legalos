import { listActiveMembers } from "@/server/services/members";
import { ActivityDetailsSection } from "@/modules/activities/details-section";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { RecordBackLink } from "@/components/layout/record-back-link";
import { formatYmd } from "@/lib/dates/ymd";
import { NotifyClient } from "@/modules/agenda/notify-client";
import { getClient } from "@/server/services/client.service";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { EventForm } from "@/modules/agenda/event-form";
import { EventSummary } from "@/modules/agenda/event-summary";
import { eventKindsFor, HEARING_OUTCOME_LABEL } from "@/modules/agenda/schemas";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { can } from "@/server/context";
import { canEditEvent, getEvent } from "@/server/services/agenda.service";
import { getCase, listCaseOptions } from "@/server/services/case.service";
import { requireTenant } from "@/server/session";
import { recordMetadata } from "@/server/record-metadata";

export function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  return recordMetadata("Evento", params, async (ctx, id) => (await getEvent(ctx, id)).title);
}

export default async function EventPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ salvo?: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "deadlines:read") && !can(ctx, "tasks:read")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const e = await getEvent(ctx, parsed.data).catch((x) => (x instanceof NotFoundError ? null : Promise.reject(x)));
  if (!e) notFound();
  const editable = canEditEvent(ctx, e.kind);
  const lockedHearing = !editable && e.kind === "HEARING";
  const members=await listActiveMembers(ctx);
  const cases = can(ctx, "cases:read") ? await listCaseOptions(ctx) : [];
  const noun = e.kind === "HEARING" ? "audiência" : "evento";
  const open = e.status !== "DONE" && e.status !== "CANCELED";
  // quem avisar na audiência futura: o cliente do compromisso ou, sem ele, o do processo
  const notify = e.kind === "HEARING" && open && e.startsAt > new Date() && can(ctx, "clients:read")
    ? e.clientId ?? (e.caseId && can(ctx, "cases:read") ? await getCase(ctx, e.caseId).then((c) => c.parties.find((p) => p.isOurClient && p.client && !p.client.deletedAt)?.client?.id ?? null).catch((x) => (x instanceof NotFoundError ? null : Promise.reject(x))) : null)
    : null;
  const person = notify ? await getClient(ctx, notify).catch((x) => (x instanceof NotFoundError ? null : Promise.reject(x))) : null;
  return (
    <div className="mx-auto max-w-3xl">
      <RecordBackLink href={`/agenda?mes=${e.date.slice(0, 7)}`}>Agenda</RecordBackLink>
      <PageHeader title={editable?`Editar ${noun}`:e.title} actions={open ? null : <Badge>{e.status === "DONE" ? "Concluído" : "Cancelado"}</Badge>} />
      {e.kind === "HEARING" && can(ctx, "deadlines:read") ? <Link href={`/agenda/${e.id}/audiencia`} className={`${buttonVariants({})} mb-4 w-full sm:w-auto`}>Abrir Modo Audiência</Link> : null}
      {e.kind === "HEARING" && e.status !== "CANCELED" && e.startsAt <= new Date() && (e.outcome || editable) ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
          <p className="min-w-0 break-words">{e.outcome ? <><span className="font-medium">Resultado: {HEARING_OUTCOME_LABEL[e.outcome]}</span>{e.outcomeNote ? <span className="text-muted"> · {e.outcomeNote}</span> : null}</> : "Esta audiência já passou. O que aconteceu?"}</p>
          {editable ? <Link href={`/agenda/${e.id}/resultado`} className={buttonVariants({ variant: "secondary", size: "sm" })}>{e.outcome ? "Próximos passos" : "Registrar resultado"}</Link> : null}
        </div>
      ) : null}
      {(await searchParams).salvo ? <Alert tone="success" className="mb-4">Audiência salva.</Alert> : null}
      {person ? <NotifyClient name={person.name} phone={person.phone} date={formatYmd(e.date)} time={e.allDay ? "" : e.startTime} location={e.location ?? ""} /> : null}
      {editable ? <EventForm
        eventId={e.id}
        canComplete={open}
        kinds={eventKindsFor(can(ctx, "deadlines:write"))}
        cases={cases}
        members={members.map(m=>({id:m.id,name:m.name}))}
        initialClientLabel={e.client?.name ?? ""}
        initial={{
          title: e.title, kind: e.kind, date: e.date, allDay: e.allDay, startTime: e.allDay ? "09:00" : e.startTime, endTime: e.endTime,
          location: e.location ?? "", description: e.description ?? "", caseId: e.caseId ?? "", clientId: e.clientId ?? "", assigneeId:e.assigneeId??"",
        }}
      /> : <EventSummary note={lockedHearing} date={e.date} allDay={e.allDay} startTime={e.startTime} endTime={e.endTime} location={e.location ?? ""} description={e.description ?? ""} caseTitle={e.case?.title} clientName={e.client?.name} />}
      <ActivityDetailsSection ctx={ctx} kind="EVENT" id={e.id} readOnly={!editable} />
    </div>
  );
}
