import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { handoffOverview, returnCare, transferCare } from "@/server/services/handoff.service";
import { moneyAlertRecipients } from "@/server/services/open-charges.service";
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

describe("passagem de carteira: compromissos, publicações e cadeia", () => {
  let seq = 0;
  async function office(label: string) {
    const o = await makeOrgWithOwner(label);
    const [a, b, c] = await Promise.all(["a", "b", "c"].map((x) => addMember(o.org.id, "LAWYER", `${label}-${x}`)));
    return { ...o, a: a!, b: b!, c: c! };
  }
  const kase = (org: string, userIds: string[], confidential = false) =>
    db.case.create({ data: { organizationId: org, title: `Caso ${++seq}`, confidential, members: { create: userIds.map((userId) => ({ organizationId: org, userId, role: "RESPONSIBLE" as const })) } } });
  const vacation = async (o: Awaited<ReturnType<typeof office>>, who: Awaited<ReturnType<typeof addMember>>, items: Parameters<typeof transferCare>[1]["items"]) => {
    await transferCare(o.ctx, { membershipId: who.membership.id, kind: "VACATION", returnOn: "2030-02-01", grantConfidential: true, items });
    return (await db.careHandoff.findFirstOrThrow({ where: { organizationId: o.org.id, fromUserId: who.user.id }, orderBy: { createdAt: "desc" } })).id;
  };

  it("compromissos futuros e publicações abertas entram na contagem, na passagem e na volta", async () => {
    const o = await office("ho-ev");
    const org = o.org.id;
    const k = await kase(org, [], true);
    const ev = (title: string, startsAt: string, status: "TODO" | "CANCELED" = "TODO") => db.agendaEvent.create({ data: { organizationId: org, title, startsAt: new Date(startsAt), assigneeId: o.a.user.id, status, caseId: k.id } });
    const hearing = await ev("Audiência", "2030-03-01T13:00:00Z");
    await ev("Passada", "2020-03-01T13:00:00Z");
    await ev("Cancelada", "2030-03-02T13:00:00Z", "CANCELED");
    const n = await db.courtNotice.create({ data: { organizationId: org, title: "Intimação", content: "x", receivedAt: new Date(), contentHash: "ho-ev", assigneeId: o.a.user.id, status: "DISTRIBUTED" } });
    const view = await handoffOverview(o.ctx, o.a.membership.id);
    expect([view.events.map((e) => e.id), view.notices.map((x) => x.id)]).toEqual([[hearing.id], [n.id]]);
    await expect(removeMember(o.ctx, o.a.membership.id)).rejects.toThrow(ConflictError);
    const h = await vacation(o, o.a, [{ type: "event", id: hearing.id, toUserId: o.b.user.id }, { type: "notice", id: n.id, toUserId: o.b.user.id }]);
    expect((await db.agendaEvent.findUniqueOrThrow({ where: { id: hearing.id } })).assigneeId).toBe(o.b.user.id);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: n.id } })).assigneeId).toBe(o.b.user.id);
    expect(await db.caseMember.count({ where: { caseId: k.id, userId: o.b.user.id } })).toBe(1);
    expect(await returnCare(o.ctx, h)).toEqual({ returned: 2, kept: 0 });
    expect((await db.agendaEvent.findUniqueOrThrow({ where: { id: hearing.id } })).assigneeId).toBe(o.a.user.id);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: n.id } })).assigneeId).toBe(o.a.user.id);
    expect(await db.caseMember.count({ where: { caseId: k.id, userId: o.b.user.id } })).toBe(0);
  });

  it("férias sobrepostas: A volta primeiro e recupera o que foi adiante; B não recebe depois", async () => {
    const o = await office("ho-chain");
    const k = await kase(o.org.id, [o.a.user.id]);
    const own = await kase(o.org.id, [o.b.user.id]);
    const task = await db.task.create({ data: { organizationId: o.org.id, title: "Ligar", assigneeId: o.a.user.id } });
    const items = (to: string) => [{ type: "case" as const, id: k.id, toUserId: to }, { type: "task" as const, id: task.id, toUserId: to }];
    const hA = await vacation(o, o.a, items(o.b.user.id));
    const hB = await vacation(o, o.b, [...items(o.c.user.id), { type: "case", id: own.id, toUserId: o.c.user.id }]);
    expect(await returnCare(o.ctx, hA)).toEqual({ returned: 2, kept: 0 });
    expect(await responsible(k.id)).toEqual([o.a.user.id]);
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBe(o.a.user.id);
    await returnCare(o.ctx, hB);
    expect(await responsible(k.id)).toEqual([o.a.user.id]);
    expect(await responsible(own.id)).toEqual([o.b.user.id]);
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBe(o.a.user.id);
    expect(await db.caseMember.count({ where: { caseId: k.id } })).toBe(1);
  });

  it("só há um responsável por processo: a volta mantém o substituto que já era da equipe", async () => {
    const o = await office("ho-team");
    const k = await kase(o.org.id, [o.a.user.id]);
    await db.caseMember.create({ data: { organizationId: o.org.id, caseId: k.id, userId: o.b.user.id, role: "COLLABORATOR" } });
    // o banco recusa um segundo responsável, então a volta nunca rebaixa um co-responsável
    await expect(db.caseMember.update({ where: { caseId_userId: { caseId: k.id, userId: o.b.user.id } }, data: { role: "RESPONSIBLE" } })).rejects.toThrow(/Unique constraint/);
    const h = await vacation(o, o.a, [{ type: "case", id: k.id, toUserId: o.b.user.id }]);
    await returnCare(o.ctx, h);
    expect(await responsible(k.id)).toEqual([o.a.user.id]);
    expect((await db.caseMember.findUniqueOrThrow({ where: { caseId_userId: { caseId: k.id, userId: o.b.user.id } } })).role).toBe("COLLABORATOR");
  });

});

describe("alerta de dinheiro", () => {
  it("inclui dono e quem gerencia o financeiro, sem suspensos", async () => {
    const o = await makeOrgWithOwner("money-alert");
    const fin = await addMember(o.org.id, "FINANCE", "money-fin");
    const gone = await addMember(o.org.id, "ADMIN", "money-gone");
    await addMember(o.org.id, "LAWYER", "money-law");
    await db.membership.update({ where: { id: gone.membership.id }, data: { status: "SUSPENDED" } });
    expect((await moneyAlertRecipients(o.org.id)).sort()).toEqual([o.ctx.userId, fin.user.id].sort());
  });
});
