import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { createEvent } from "@/server/services/agenda.service";
import { findScheduleConflicts } from "@/server/services/schedule-conflict.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const base = { title: "Audiência", kind: "HEARING" as const, date: "2030-03-10", allDay: false, startTime: "14:00", endTime: "", location: "", description: "", caseId: "", clientId: "" };
const query = (userIds: string[], extra: Record<string, unknown> = {}) => ({ date: "2030-03-10", allDay: false, startTime: "14:30", endTime: "15:00", userIds, ...extra });

describe("Agenda: aviso de horário repetido", () => {
  it("avisa só a mesma pessoa no mesmo horário, sem bloquear a gravação", async () => {
    const a = await makeOrgWithOwner("choque");
    const me = a.ctx.userId;
    const first = await createEvent(a.ctx, { ...base, assigneeId: me });
    const found = await findScheduleConflicts(a.ctx, query([me]));
    expect(found).toMatchObject([{ id: first.id, title: "Audiência", startTime: "14:00", date: "2030-03-10" }]);
    // sem término ocupa uma hora: 15:00 já está livre; antes das 14:00 também
    expect(await findScheduleConflicts(a.ctx, query([me], { startTime: "15:00", endTime: "" }))).toEqual([]);
    expect(await findScheduleConflicts(a.ctx, query([me], { startTime: "13:00", endTime: "14:00" }))).toEqual([]);
    expect(await findScheduleConflicts(a.ctx, query([me], { date: "2030-03-11" }))).toEqual([]);
    expect(await findScheduleConflicts(a.ctx, query([]))).toEqual([]);
    expect(await findScheduleConflicts(a.ctx, query([me], { allDay: true }))).toEqual([]);
    // o serviço de criação continua gravando (MCP, importações e automações usam este caminho)
    await expect(createEvent(a.ctx, { ...base, assigneeId: me })).resolves.toBeTruthy();
  });

  it("ignora encerrados e excluídos; remarcar não conta contra si nem avisa sem mudar horário", async () => {
    const a = await makeOrgWithOwner("remarca");
    const me = a.ctx.userId;
    const one = await createEvent(a.ctx, { ...base, assigneeId: me });
    expect(await findScheduleConflicts(a.ctx, query([me], { startTime: "14:00", endTime: "", eventId: one.id }))).toEqual([]);
    const two = await createEvent(a.ctx, { ...base, title: "Reunião", startTime: "17:00", assigneeId: me });
    expect(await findScheduleConflicts(a.ctx, query([me], { startTime: "17:00", endTime: "", eventId: two.id }))).toEqual([]);
    expect(await findScheduleConflicts(a.ctx, query([me], { startTime: "14:00", endTime: "", eventId: two.id }))).toMatchObject([{ id: one.id }]);
    await db.agendaEvent.update({ where: { id: one.id }, data: { status: "CANCELED" } });
    expect(await findScheduleConflicts(a.ctx, query([me]))).toEqual([]);
    await db.agendaEvent.update({ where: { id: one.id }, data: { status: "TODO", deletedAt: new Date() } });
    expect(await findScheduleConflicts(a.ctx, query([me]))).toEqual([]);
  });

  it("vale para colaborador e não revela título de processo sigiloso", async () => {
    const a = await makeOrgWithOwner("sigilo");
    const b = await makeOrgWithOwner("outro");
    const lawyer = await addMember(a.org.id, "LAWYER");
    const secret = await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", confidential: true } });
    const e = await createEvent(a.ctx, { ...base, title: "Segredo absoluto", caseId: secret.id, assigneeId: a.ctx.userId });
    await db.activityCollaborator.create({ data: { organizationId: a.org.id, activityKind: "EVENT", activityId: e.id, userId: lawyer.ctx.userId } });
    const [hit] = await findScheduleConflicts(lawyer.ctx, query([a.ctx.userId]));
    expect(hit).toMatchObject({ id: null, title: null, startTime: "14:00" });
    expect(JSON.stringify(hit)).not.toContain("Segredo");
    expect(await findScheduleConflicts(a.ctx, query([lawyer.ctx.userId]))).toMatchObject([{ id: e.id, title: "Segredo absoluto" }]);
    expect(await findScheduleConflicts(b.ctx, query([a.ctx.userId]))).toEqual([]);
    // processo excluído some da agenda: também não vira aviso
    await db.case.update({ where: { id: secret.id }, data: { deletedAt: new Date() } });
    expect(await findScheduleConflicts(a.ctx, query([a.ctx.userId]))).toEqual([]);
  });
});
