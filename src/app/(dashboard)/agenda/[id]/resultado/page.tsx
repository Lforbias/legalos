import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/lib/db/client";
import { formatYmd } from "@/lib/dates/ymd";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { HearingOutcome } from "@/modules/agenda/hearing-outcome";
import { can } from "@/server/context";
import { getEvent } from "@/server/services/agenda.service";
import { listCaseOptions } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Resultado da audiência" };

export default async function HearingOutcomePage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  const canEvent = can(ctx, "deadlines:write");
  if (!canEvent) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const e = await getEvent(ctx, parsed.data).catch((x) => (x instanceof NotFoundError ? null : Promise.reject(x)));
  if (!e || e.kind !== "HEARING") notFound();
  const [members, cases, reminder] = await Promise.all([
    listActiveMembers(ctx),
    can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([]),
    db.whatsappDialog.findFirst({ where: { organizationId: ctx.organizationId, kind: "HEARING", active: true }, select: { id: true } }),
  ]);
  const client = can(ctx, "clients:read") ? e.client ?? cases.find((c) => c.id === e.caseId)?.client ?? null : null;
  const blocked = e.status === "CANCELED" ? "Esta audiência está cancelada." : e.startsAt > new Date() ? "Esta audiência ainda não aconteceu." : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Depois da audiência" description={[e.title, `${formatYmd(e.date)}${e.allDay ? "" : `, ${e.startTime}`}`, e.case?.title, client?.name].filter(Boolean).join(" · ")} />
      {blocked ? (
        <>
          <p className="text-sm text-muted">{blocked}</p>
          <Link href={`/agenda/${e.id}`} className={buttonVariants({ variant: "secondary" })}>Ver audiência</Link>
        </>
      ) : (
        <HearingOutcome
          event={{ id: e.id, title: e.title, startTime: e.allDay ? "" : e.startTime, location: e.location ?? "", caseId: e.caseId ?? "", assigneeId: members.some((m) => m.id === e.assigneeId) ? e.assigneeId! : "" }}
          saved={e.outcome ? { outcome: e.outcome, note: e.outcomeNote ?? "" } : null}
          allowed={(["hearing", "deadline", "task"] as const).filter((n) => (n === "hearing" ? canEvent : n === "deadline" ? can(ctx, "deadlines:write") && can(ctx, "cases:read") : can(ctx, "tasks:write")))}
          reminderOn={Boolean(reminder)}
          members={members.map((m) => ({ id: m.id, name: m.name }))}
          cases={cases}
          client={client}
          userId={ctx.userId}
          canSettle={can(ctx, "tasks:write") && can(ctx, "cases:read")}
        />
      )}
    </div>
  );
}
