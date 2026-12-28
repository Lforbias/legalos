import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { updateEvent } from "@/server/services/agenda.service";
import { listPendingHearings, recordHearingOutcome } from "@/server/services/hearing-outcome.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe("Agenda: resultado da audiência", () => {
  it("cobra só as recentes, minhas ou sem responsável, e não cria nada ao registrar", async () => {
    const a = await makeOrgWithOwner("resultado");
    const other = await addMember(a.org.id, "LAWYER");
    const org = a.org.id;
    const make = (title: string, startsAt: Date, extra: Record<string, unknown> = {}) => db.agendaEvent.create({ data: { organizationId: org, title, kind: "HEARING", startsAt, ...extra } });
    const recent = await make("Recente", ago(1), { assigneeId: a.ctx.userId });
    await make("Sem responsável", ago(2), { status: "DONE" });
    await make("Antiga importada", ago(30));
    await make("Futura", ago(-1));
    await make("Cancelada", ago(1), { status: "CANCELED" });
    await make("De outra pessoa", ago(1), { assigneeId: other.ctx.userId });
    await make("Reunião", ago(1), { kind: "MEETING" });
    expect((await listPendingHearings(a.ctx)).map((e) => e.title)).toEqual(["Recente", "Sem responsável"]);

    await recordHearingOutcome(a.ctx, recent.id, { outcome: "POSTPONED", note: "Juiz ausente" });
    expect(await db.agendaEvent.findUniqueOrThrow({ where: { id: recent.id } })).toMatchObject({ outcome: "POSTPONED", outcomeNote: "Juiz ausente", status: "DONE", outcomeById: a.ctx.userId });
    expect((await listPendingHearings(a.ctx)).map((e) => e.title)).toEqual(["Sem responsável"]);
    expect(await db.task.count({ where: { organizationId: org } })).toBe(0);
    expect(await db.deadline.count({ where: { organizationId: org } })).toBe(0);
    expect(await db.agendaEvent.count({ where: { organizationId: org } })).toBe(7);

    // remarcar a própria audiência apaga o resultado, que era da data anterior
    await updateEvent(a.ctx, recent.id, { title: "Recente", kind: "HEARING", date: "2031-01-10", allDay: false, startTime: "10:00", endTime: "", location: "", description: "", caseId: "", clientId: "" });
    expect(await db.agendaEvent.findUniqueOrThrow({ where: { id: recent.id } })).toMatchObject({ outcome: null, outcomeNote: null, status: "TODO", completedAt: null });
  });

  it("recusa futura, não audiência, sigiloso sem acesso e outro escritório", async () => {
    const a = await makeOrgWithOwner("recusa");
    const b = await makeOrgWithOwner("alheio");
    const lawyer = await addMember(a.org.id, "LAWYER");
    const secret = await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", confidential: true } });
    const make = (data: Record<string, unknown>) => db.agendaEvent.create({ data: { organizationId: a.org.id, title: "Audiência", kind: "HEARING", startsAt: ago(1), ...data } });
    const hidden = await make({ caseId: secret.id });
    expect(await listPendingHearings(lawyer.ctx)).toEqual([]);
    const input = { outcome: "HELD" as const, note: "" };
    await expect(recordHearingOutcome(lawyer.ctx, hidden.id, input)).rejects.toThrow("não encontrado");
    await expect(recordHearingOutcome(b.ctx, hidden.id, input)).rejects.toThrow("não encontrado");
    await expect(recordHearingOutcome(a.ctx, (await make({ startsAt: ago(-2) })).id, input)).rejects.toThrow("ainda não aconteceu");
    await expect(recordHearingOutcome(a.ctx, (await make({ kind: "MEETING" })).id, input)).rejects.toThrow("só é registrado em audiências");
  });
});
