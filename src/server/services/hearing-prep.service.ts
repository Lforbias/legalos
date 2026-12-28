/**
 * Modo Audiência: junta, numa tela só, o que o advogado precisa no fórum e guarda as anotações da audiência.
 * Nada é enviado a ninguém e nada é guardado no aparelho.
 */
import { db } from "@/lib/db/client";
import { utcToZoned } from "@/lib/dates/zoned";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseMoneyBR } from "@/lib/validation/money";
import { hearingPrepSchema, type HearingPrepInput, type Witness } from "@/modules/agenda/hearing-prep";
import { assertCan, can, type TenantContext } from "@/server/context";
import { getEvent } from "./agenda.service";
import { audit } from "./audit.service";

async function hearing(ctx: TenantContext, eventId: string) {
  assertCan(ctx, "deadlines:read");
  const e = await getEvent(ctx, eventId); // escritório e sigilo do processo
  if (e.kind !== "HEARING") throw new NotFoundError("Audiência não encontrada.");
  return e;
}

/** Primeiro endereço http(s) digitado no local ou na descrição (sala virtual). */
export function meetingLink(...texts: (string | null | undefined)[]) {
  for (const t of texts) {
    const found = t?.match(/https?:\/\/[^\s<>"]+/i)?.[0].replace(/[).,;\]]+$/, "");
    if (found) return found;
  }
  return null;
}

export async function getHearingSheet(ctx: TenantContext, eventId: string) {
  const e = await hearing(ctx, eventId);
  const org = ctx.organizationId;
  const canEdit = can(ctx, "deadlines:write");

  const kase = e.caseId && can(ctx, "cases:read")
    ? await db.case.findFirst({
        where: { id: e.caseId, organizationId: org, deletedAt: null },
        select: {
          id: true, title: true, number: true, court: true, courtUnit: true, subject: true, notes: true, confidential: true,
          parties: { orderBy: { createdAt: "asc" }, select: { name: true, isOurClient: true, clientId: true } },
        },
      })
    : null;

  const clientId = e.clientId ?? kase?.parties.find((p) => p.isOurClient && p.clientId)?.clientId ?? null;
  const client = clientId && can(ctx, "clients:read")
    ? await db.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, select: { id: true, name: true, phone: true } })
    : null;

  const movements = kase
    ? await db.caseEvent.findMany({
        where: { organizationId: org, caseId: kase.id, source: { not: "AUTOMATIC" } },
        orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
        take: 5,
        select: { id: true, title: true, description: true, occurredAt: true },
      })
    : [];

  const documents = kase && can(ctx, "documents:read")
    ? await db.document.findMany({ where: { organizationId: org, caseId: kase.id, deletedAt: null }, orderBy: { createdAt: "desc" }, take: 15, select: { id: true, name: true } })
    : [];

  const own = await db.hearingPrep.findFirst({ where: { eventId: e.id, organizationId: org } });
  // audiência remarcada (compromisso novo): parte das anotações da anterior do mesmo processo, sem gravar nada
  const earlier = own || !e.caseId
    ? null
    : await db.hearingPrep.findFirst({
        where: { organizationId: org, eventId: { not: e.id }, event: { caseId: e.caseId, deletedAt: null, kind: "HEARING", startsAt: { lt: e.startsAt } } },
        orderBy: { event: { startsAt: "desc" } },
        include: { event: { select: { startsAt: true } } },
      });
  const source = own ?? earlier;
  // confirmação vale para a data em que foi feita
  const stillValid = own?.confirmedFor.getTime() === e.startsAt.getTime();
  const witnesses = ((source?.witnesses as Witness[] | undefined) ?? []).map((w) => ({ ...w, confirmed: stillValid && w.confirmed }));

  return {
    event: {
      id: e.id, title: e.title, date: e.date, startTime: e.allDay ? "" : e.startTime, endTime: e.endTime,
      location: e.location ?? "", description: e.description ?? "", canceled: e.status === "CANCELED", happened: e.startsAt <= new Date(), outcome: e.outcome,
    },
    link: meetingLink(e.location, e.description),
    case: kase,
    client,
    movements: movements.map((m) => ({ ...m, date: utcToZoned(m.occurredAt, ctx.timezone).ymd })),
    documents,
    prep: {
      claims: source?.claims ?? "",
      evidence: source?.evidence ?? "",
      // o piso de acordo é estratégia: só quem cuida de audiência (advogado/controladoria) recebe o valor
      settlementFloor: canEdit ? (source?.settlementFloor?.toFixed(2).replace(".", ",") ?? "") : "",
      witnesses,
      version: own?.updatedAt.toISOString() ?? "",
    },
    copiedFrom: earlier ? utcToZoned(earlier.event.startsAt, ctx.timezone).ymd : null,
    canEdit,
  };
}
export type HearingSheet = Awaited<ReturnType<typeof getHearingSheet>>;

export async function saveHearingPrep(ctx: TenantContext, eventId: string, raw: HearingPrepInput) {
  assertCan(ctx, "deadlines:write");
  const v = hearingPrepSchema.parse(raw);
  const e = await hearing(ctx, eventId);
  const floor = v.settlementFloor ? parseMoneyBR(v.settlementFloor) : null;
  if (v.settlementFloor && floor === null) throw new ValidationError("Piso de acordo inválido. Exemplo: 12.500,00", { settlementFloor: ["Valor inválido."] });
  const data = {
    claims: v.claims || null, evidence: v.evidence || null, settlementFloor: floor, witnesses: v.witnesses,
    confirmedFor: e.startsAt, updatedById: ctx.userId, updatedAt: new Date(),
  };
  const stale = () => new ConflictError("Outra pessoa salvou estas anotações. Recarregue a página antes de salvar.");
  await db.$transaction(async (tx) => {
    if (v.version) {
      const done = await tx.hearingPrep.updateMany({ where: { eventId: e.id, organizationId: ctx.organizationId, updatedAt: new Date(v.version) }, data });
      if (done.count !== 1) throw stale();
    } else {
      const done = await tx.hearingPrep.createMany({ data: [{ ...data, eventId: e.id, organizationId: ctx.organizationId }], skipDuplicates: true });
      if (done.count !== 1) throw stale();
    }
    await audit({ action: "agenda.hearing_prep", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "agenda_event", resourceId: e.id, meta: ctx.meta }, tx);
  });
}
