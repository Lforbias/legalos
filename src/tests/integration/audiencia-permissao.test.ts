import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { activityTypes } from "@/modules/agenda/activity-types";
import { createActivityChecklist } from "@/server/services/activity-details.service";
import { listActivities } from "@/server/services/activity.service";
import { changeEventStatus, createEvent, deleteEvent, getEvent, updateEvent } from "@/server/services/agenda.service";
import { listPendingHearings, recordHearingOutcome } from "@/server/services/hearing-outcome.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const input = { title: "Audiência", kind: "HEARING" as const, date: "2031-01-10", allDay: false, startTime: "10:00", endTime: "", location: "", description: "", caseId: "", clientId: "" };

describe("Agenda: audiência é só leitura para quem não edita prazos", () => {
  it("assistente consulta, mas não cria, altera, conclui nem exclui audiência", async () => {
    const a = await makeOrgWithOwner("aud-permissao");
    const assistant = (await addMember(a.org.id, "ASSISTANT")).ctx;
    const hearing = await db.agendaEvent.create({ data: { organizationId: a.org.id, title: "Audiência", kind: "HEARING", startsAt: new Date(Date.now() - 86_400_000) } });

    expect((await getEvent(assistant, hearing.id)).id).toBe(hearing.id);
    await expect(createEvent(assistant, input)).rejects.toThrow();
    await expect(updateEvent(assistant, hearing.id, input)).rejects.toThrow();
    await expect(updateEvent(assistant, hearing.id, { ...input, kind: "MEETING" })).rejects.toThrow();
    await expect(changeEventStatus(assistant, hearing.id, "DONE")).rejects.toThrow();
    await expect(recordHearingOutcome(assistant, hearing.id, { outcome: "HELD", note: "" })).rejects.toThrow();
    await expect(createActivityChecklist(assistant, "EVENT", hearing.id, { title: "Lista", items: ["um"] })).rejects.toThrow();
    await expect(deleteEvent(assistant, hearing.id)).rejects.toThrow();
    expect(await listPendingHearings(assistant)).toEqual([]);
    expect(activityTypes(assistant)).not.toContain("audiencia");
    expect(await db.agendaEvent.findUniqueOrThrow({ where: { id: hearing.id } })).toMatchObject({ kind: "HEARING", status: "TODO", deletedAt: null });
    const list = await listActivities(assistant, {});
    expect(list.items.find((i) => i.id === hearing.id)?.canWrite).toBe(false);

    // reunião continua liberada, mas não vira audiência
    const meeting = await createEvent(assistant, { ...input, kind: "MEETING" });
    await expect(updateEvent(assistant, meeting.id, input)).rejects.toThrow();
    await changeEventStatus(assistant, meeting.id, "DONE");
    await deleteEvent(assistant, meeting.id);

    for (const role of ["LAWYER", "CONTROLLER"] as const) {
      const ctx = (await addMember(a.org.id, role)).ctx;
      await updateEvent(ctx, hearing.id, input);
    }
  });
});
