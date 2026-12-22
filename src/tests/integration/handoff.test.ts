import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { handoffOverview, returnCare, transferCare } from "@/server/services/handoff.service";
import { removeMember, setMemberStatus } from "@/server/services/membership.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const day = (s: string) => new Date(`${s}T00:00:00Z`);

async function scenario(label: string) {
  const o = await makeOrgWithOwner(label);
  const leaving = await addMember(o.org.id, "LAWYER", `${label}-sai`);
  const sub = await addMember(o.org.id, "LAWYER", `${label}-fica`);
  const org = o.org.id;
  const mkCase = (title: string, confidential: boolean) =>
    db.case.create({ data: { organizationId: org, title, confidential, members: { create: { organizationId: org, userId: leaving.user.id, role: "RESPONSIBLE" } } } });
  const open = await mkCase("Aberto", false);
  const secret = await mkCase("Sigiloso", true);
  const deadline = await db.deadline.create({ data: { organizationId: org, caseId: secret.id, title: "Contestar", dueDate: day("2030-01-10"), responsibleId: leaving.user.id } });
  const orphanable = await db.deadline.create({ data: { organizationId: org, caseId: open.id, title: "Sem responsável", dueDate: day("2030-01-11"), createdById: leaving.user.id } });
  const task = await db.task.create({ data: { organizationId: org, title: "Ligar", assigneeId: leaving.user.id } });
  await db.task.create({ data: { organizationId: org, title: "Feita", assigneeId: leaving.user.id, status: "DONE" } });
  const items = (to: string) => [
    { type: "case" as const, id: open.id, toUserId: to },
    { type: "case" as const, id: secret.id, toUserId: to },
    { type: "deadline" as const, id: deadline.id, toUserId: to },
    { type: "deadline" as const, id: orphanable.id, toUserId: to },
    { type: "task" as const, id: task.id, toUserId: to },
  ];
  return { ...o, leaving, sub, open, secret, deadline, orphanable, task, items };
}

const responsible = async (caseId: string) => (await db.caseMember.findMany({ where: { caseId, role: "RESPONSIBLE" } })).map((m) => m.userId);

describe("passagem de carteira", () => {
  let A: Awaited<ReturnType<typeof scenario>>;
  let B: Awaited<ReturnType<typeof scenario>>;
  beforeAll(async () => {
    A = await scenario("ho-A");
    B = await scenario("ho-B");
  });

  it("só administrador do escritório, e sem alcançar outro escritório", async () => {
    await expect(handoffOverview(A.sub.ctx, A.leaving.membership.id)).rejects.toThrow(ForbiddenError);
    await expect(handoffOverview(A.ctx, B.leaving.membership.id)).rejects.toThrow(NotFoundError);
    const base = { membershipId: A.leaving.membership.id, kind: "DEPARTURE" as const, grantConfidential: true };
    await expect(transferCare(A.ctx, { ...base, items: [{ type: "task", id: B.task.id, toUserId: A.sub.user.id }] })).rejects.toThrow(ConflictError);
    await expect(transferCare(A.ctx, { ...base, items: A.items(B.sub.user.id) })).rejects.toThrow(ValidationError);
  });

  it("lista só o que está em aberto e bloqueia a remoção, mas não a suspensão", async () => {
    const o = await handoffOverview(A.ctx, A.leaving.membership.id);
    expect([o.cases.length, o.deadlines.length, o.tasks.length]).toEqual([2, 2, 1]);
    await expect(removeMember(A.ctx, A.leaving.membership.id)).rejects.toThrow(ConflictError);
    expect(await setMemberStatus(A.ctx, A.leaving.membership.id, "SUSPENDED")).toEqual({ pending: 5 });
  });

  it("processo sigiloso exige autorização; nada muda sem ela", async () => {
    await expect(transferCare(A.ctx, { membershipId: A.leaving.membership.id, kind: "DEPARTURE", items: A.items(A.sub.user.id) })).rejects.toThrow(ValidationError);
    expect(await responsible(A.open.id)).toEqual([A.leaving.user.id]);
  });

  it("repassa em bloco, registra e libera a remoção", async () => {
    const r = await transferCare(A.ctx, { membershipId: A.leaving.membership.id, kind: "DEPARTURE", grantConfidential: true, items: A.items(A.sub.user.id) });
    expect(r).toEqual({ moved: 5, remaining: 0 });
    expect(await responsible(A.secret.id)).toEqual([A.sub.user.id]);
    expect((await db.deadline.findUniqueOrThrow({ where: { id: A.orphanable.id } })).responsibleId).toBe(A.sub.user.id);
    expect((await db.task.findUniqueOrThrow({ where: { id: A.task.id } })).assigneeId).toBe(A.sub.user.id);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "member.handoff" } })).toBe(1);
    expect(await db.notification.count({ where: { userId: A.sub.user.id, kind: "member.handoff" } })).toBe(1);
    await removeMember(A.ctx, A.leaving.membership.id);
    expect(await db.caseMember.count({ where: { userId: A.leaving.user.id, organizationId: A.org.id } })).toBe(0);
  });

  it("férias: exige data, devolve só o que segue aberto e revoga o acesso criado", async () => {
    const membershipId = B.leaving.membership.id;
    const base = { membershipId, kind: "VACATION" as const, grantConfidential: true, items: B.items(B.sub.user.id) };
    await expect(transferCare(B.ctx, base)).rejects.toThrow(ValidationError);
    await transferCare(B.ctx, { ...base, returnOn: "2030-02-01" });
    await db.task.update({ where: { id: B.task.id }, data: { status: "DONE" } });
    const h = (await handoffOverview(B.ctx, membershipId)).history[0]!;
    await expect(returnCare(A.ctx, h.id)).rejects.toThrow(NotFoundError);
    expect(await returnCare(B.ctx, h.id)).toEqual({ returned: 4, kept: 1 });
    expect(await responsible(B.secret.id)).toEqual([B.leaving.user.id]);
    expect((await db.deadline.findUniqueOrThrow({ where: { id: B.orphanable.id } })).responsibleId).toBeNull();
    expect(await db.caseMember.count({ where: { userId: B.sub.user.id } })).toBe(0);
    await expect(returnCare(B.ctx, h.id)).rejects.toThrow(ConflictError);
  });
});
