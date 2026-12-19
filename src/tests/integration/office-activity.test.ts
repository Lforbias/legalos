import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { listOfficeActivities } from "@/server/services/office-activity.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("Atividades do escritório", () => {
  it("mostra o que aconteceu, do mais novo ao mais antigo, com autor e link, e não vaza para outro escritório", async () => {
    const a = await makeOrgWithOwner("atv-a");
    const b = await makeOrgWithOwner("atv-b");
    const c = await db.case.create({ data: { organizationId: a.org.id, title: "Caso A" } });
    const t = await db.task.create({ data: { organizationId: a.org.id, title: "Tarefa A", createdById: a.owner.id, createdAt: new Date("2026-12-01T10:00:00Z") } });
    await db.deadline.create({ data: { organizationId: a.org.id, caseId: c.id, title: "Prazo A", dueDate: new Date("2026-12-20T00:00:00Z"), createdById: a.owner.id, createdAt: new Date("2026-12-02T10:00:00Z") } });
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId: c.id, source: "INTERNAL", kind: "NOTE", title: "Andamento A", createdById: a.owner.id, createdAt: new Date("2026-12-03T10:00:00Z") } });
    await db.task.create({ data: { organizationId: b.org.id, title: "Tarefa de outro escritório" } });
    const cb = await db.case.create({ data: { organizationId: b.org.id, title: "Caso B" } });
    await db.caseEvent.create({ data: { organizationId: b.org.id, caseId: cb.id, source: "INTERNAL", kind: "NOTE", title: "Andamento B" } });

    const r = await listOfficeActivities(a.ctx);
    const subjects = r.items.map((i) => i.subject).join("|");
    expect(subjects).not.toContain("outro escritório");
    expect(subjects).not.toContain("Caso B");
    expect(r.items.map((i) => i.kind)).toEqual(["CASE_EVENT", "DEADLINE_CREATED", "TASK_CREATED"]);
    expect(r.items[0]).toMatchObject({ actorName: a.owner.name, href: `/processos/${c.id}` });
    expect(r.items[2]?.href).toBe(`/tarefas/${t.id}`);

    const other = await listOfficeActivities(b.ctx);
    expect(other.items.map((i) => i.subject).join("|")).not.toContain("Caso A");
  });

  it("pagina com 'ver mais' pelo cursor de data", async () => {
    const a = await makeOrgWithOwner("atv-pag");
    for (let i = 0; i < 5; i++) await db.task.create({ data: { organizationId: a.org.id, title: `T${i}`, createdAt: new Date(`2026-11-0${i + 1}T10:00:00Z`) } });
    const p1 = await listOfficeActivities(a.ctx, { limit: 3 });
    expect(p1.items.map((i) => i.subject)).toEqual(["T4", "T3", "T2"]);
    expect(p1.nextBefore).toBeTruthy();
    const p2 = await listOfficeActivities(a.ctx, { limit: 3, before: new Date(p1.nextBefore!) });
    expect(p2.items.map((i) => i.subject)).toEqual(["T1", "T0"]);
    expect(p2.nextBefore).toBeNull();
  });

  it("respeita sigilo de processo e permissões", async () => {
    const a = await makeOrgWithOwner("atv-sigilo");
    const lawyer = await addMember(a.org.id, "LAWYER", "advogado");
    const secret = await db.case.create({ data: { organizationId: a.org.id, title: "Caso sigiloso", confidential: true } });
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId: secret.id, source: "INTERNAL", kind: "NOTE", title: "Andamento sigiloso" } });
    await db.deadline.create({ data: { organizationId: a.org.id, caseId: secret.id, title: "Prazo sigiloso", dueDate: new Date("2026-12-20T00:00:00Z") } });
    await db.task.create({ data: { organizationId: a.org.id, caseId: secret.id, title: "Tarefa sigilosa" } });
    await db.document.create({ data: { organizationId: a.org.id, caseId: secret.id, name: "doc-sigiloso.pdf", mimeType: "application/pdf", sizeBytes: 1, sha256: "x", storageKey: `k-${secret.id}` } });
    await db.task.create({ data: { organizationId: a.org.id, title: "Tarefa comum" } });

    expect((await listOfficeActivities(a.ctx)).items.map((i) => i.subject).join("|")).toContain("sigiloso");
    const seen = (await listOfficeActivities(lawyer.ctx)).items.map((i) => i.subject).join("|");
    expect(seen).toContain("Tarefa comum");
    expect(seen).not.toContain("igilos");

    await db.caseMember.create({ data: { organizationId: a.org.id, caseId: secret.id, userId: lawyer.user.id } });
    expect((await listOfficeActivities(lawyer.ctx)).items.map((i) => i.subject).join("|")).toContain("Andamento sigiloso");
  });
});
