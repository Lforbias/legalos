import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { reassignEntries, remindOwner, teamBoard } from "@/server/services/manager-team.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const DAY = 86_400_000;

async function setup(label: string) {
  const a = await makeOrgWithOwner(label);
  const org = a.org.id;
  const b = await addMember(org, "LAWYER", `${label}-b`);
  const c = await addMember(org, "LAWYER", `${label}-c`);
  const account = await db.whatsappAccount.create({ data: { organizationId: org, label: "Escritório", provider: "QR", riskAckAt: new Date() } });
  const conversation = async (waId: string, assignedToId: string | null, caseId: string | null = null) => {
    const conv = await db.whatsappConversation.create({ data: { organizationId: org, accountId: account.id, waId, contactName: `Contato ${waId.slice(-2)}`, assignedToId, caseId, lastMessageAt: new Date() } });
    await db.whatsappMessage.create({ data: { organizationId: org, conversationId: conv.id, direction: "IN", status: "RECEIVED", body: "Alguém pode me responder?", createdAt: new Date(Date.now() - 3 * DAY) } });
    return conv;
  };
  return { ...a, b, c, conversation };
}

describe("Gestor diário: equipe", () => {
  it("mostra quem deve o quê, lembra uma vez por dia e redistribui tarefa, conversa e item juntos", async () => {
    const a = await setup("equipe");
    const org = a.org.id;
    const where = { organizationId: org };
    const conv = await a.conversation("5571999990001", a.b.user.id);
    await a.conversation("5571999990002", null);
    const task = await db.task.create({ data: { ...where, title: "Responder o contato 01", assigneeId: a.b.user.id, dueDate: new Date(Date.now() - 2 * DAY) } });
    const run = await db.dailyManagerRun.create({ data: { ...where, status: "DONE" } });
    const item = await db.dailyManagerItem.create({ data: { ...where, runId: run.id, conversationId: conv.id, pendingOf: "OFFICE", taskId: task.id, assigneeId: a.b.user.id } });

    const board = await teamBoard(a.ctx);
    const owed = board.people.find((p) => p.id === a.b.user.id)!;
    expect(owed).toMatchObject({ waiting: 1, overdueTasks: 1, oldestWaitingDays: 3, openConversations: 1, openTasks: 1 });
    expect(owed.entries).toHaveLength(1);
    expect(board.people.find((p) => p.id === null)!.waiting).toBe(1);
    await expect(teamBoard(a.b.ctx)).rejects.toThrow();

    expect(await remindOwner(a.ctx, a.b.user.id, undefined, "até as 14h")).toEqual({ reminded: 1, skipped: 0 });
    await expect(remindOwner(a.ctx, a.b.user.id)).rejects.toThrow("Já foi lembrado hoje");
    expect((await db.taskComment.findMany({ where })).map((x) => x.body)).toEqual(["Lembrete da coordenação. até as 14h"]);
    // O comentário já avisa: um aviso só.
    expect(await db.notification.count({ where: { ...where, userId: a.b.user.id } })).toBe(1);
    expect((await teamBoard(a.ctx)).people.find((p) => p.id === a.b.user.id)!.entries[0]!.reminded).toContain("lembrado hoje por");

    expect(await reassignEntries(a.ctx, [`c:${conv.id}`], a.c.user.id)).toEqual({ moved: 1, skipped: [] });
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBe(a.c.user.id);
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: conv.id } })).assignedToId).toBe(a.c.user.id);
    expect((await db.dailyManagerItem.findUniqueOrThrow({ where: { id: item.id } })).assigneeId).toBe(a.c.user.id);
    expect(await db.auditLog.count({ where: { ...where, action: "daily_manager.reassign" } })).toBe(1);
    expect(await db.whatsappMessage.count({ where: { ...where, direction: "OUT" } })).toBe(0);
  });

  it("respeita o sigilo: esconde de quem não é da equipe do processo e não move para quem não vê", async () => {
    const a = await setup("equipe-sigilo");
    const org = a.org.id;
    const kase = await db.case.create({ data: { organizationId: org, title: "Processo reservado", confidential: true, members: { create: { organizationId: org, userId: a.b.user.id } } } });
    const conv = await a.conversation("5571999990003", a.b.user.id, kase.id);
    const task = await db.task.create({ data: { organizationId: org, title: "Tarefa reservada", assigneeId: a.b.user.id, dueDate: new Date(Date.now() - 2 * DAY) } });
    const run = await db.dailyManagerRun.create({ data: { organizationId: org, status: "DONE" } });
    await db.dailyManagerItem.create({ data: { organizationId: org, runId: run.id, conversationId: conv.id, pendingOf: "OFFICE", taskId: task.id } });

    // Coordenação sem `organization:manage` e fora da equipe: nem a conversa nem a tarefa dela aparecem.
    const role = await db.role.create({ data: { organizationId: org, key: "COORD", name: "Coordenação", permissions: ["whatsapp:read", "whatsapp:write", "whatsapp:manage", "tasks:read", "tasks:write", "cases:read"] } });
    await db.membership.update({ where: { id: a.c.membership.id }, data: { roleId: role.id } });
    const coord = { ...a.c.ctx, permissions: new Set(role.permissions) as typeof a.c.ctx.permissions };
    expect((await teamBoard(coord)).people.flatMap((p) => p.entries)).toEqual([]);
    expect((await reassignEntries(coord, [`c:${conv.id}`], a.c.user.id)).moved).toBe(0);

    const result = await reassignEntries(a.ctx, [`c:${conv.id}`], a.c.user.id);
    expect(result.moved).toBe(0);
    expect(result.skipped[0]!.reason).toContain("sigiloso");
    expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBe(a.b.user.id);
  });
});
