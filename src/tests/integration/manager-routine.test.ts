import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { postponeItems, routineOverview, runHistory } from "@/server/services/manager-routine.service";
import { addMember, makeOrgWithOwner } from "./helpers";

async function setup(label: string) {
  const a = await makeOrgWithOwner(label);
  const org = a.org.id;
  const account = await db.whatsappAccount.create({ data: { organizationId: org, label: "Escritório", provider: "QR", riskAckAt: new Date() } });
  const run = await db.dailyManagerRun.create({ data: { organizationId: org, status: "DONE", total: 3, done: 3 } });
  const add = async (name: string, waId: string, data: { confidential?: boolean; exception?: string; resolved?: boolean } = {}) => {
    const kase = data.confidential ? await db.case.create({ data: { organizationId: org, title: "Caso reservado", confidential: true } }) : null;
    const conv = await db.whatsappConversation.create({ data: { organizationId: org, accountId: account.id, waId, contactName: name, caseId: kase?.id, lastMessageAt: new Date() } });
    const item = await db.dailyManagerItem.create({
      data: {
        organizationId: org, runId: run.id, conversationId: conv.id, pendingOf: "OFFICE", summary: "resumo interno", suggestion: "rascunho", exception: data.exception,
        waitingSince: new Date(Date.now() - 2 * 86_400_000), resolvedAt: data.resolved ? new Date() : null, resolvedById: data.resolved ? a.ctx.userId : null,
      },
    });
    return { conv, item };
  };
  return { ...a, add };
}

describe("Rotina do gestor", () => {
  it("monta o relatório, adia em lote pulando urgente e guarda o histórico", async () => {
    const a = await setup("rotina");
    const one = await a.add("Contato Um", "5571999990001");
    const urgent = await a.add("Contato Dois", "5571999990002", { exception: "Prazo" });
    await a.add("Contato Três", "5571999990003", { resolved: true });

    const before = await routineOverview(a.ctx);
    expect(before.text).toContain("- Responder: 1");
    expect(before.text).toContain("Contato Um — desde");
    expect(before.text).toContain("Contato Três — Usuário rotina-owner");
    expect(before.text).not.toContain("resumo interno");

    const day = addDays(todayYmd(a.ctx.timezone), 2);
    const r = await postponeItems(a.ctx, { itemIds: [one.item.id, urgent.item.id], day });
    expect(r.done).toBe(1);
    expect(r.skipped[0]).toContain("urgente");
    expect((await postponeItems(a.ctx, { itemIds: [one.item.id], day })).done).toBe(0);
    await expect(postponeItems(a.ctx, { itemIds: [one.item.id], day: todayYmd(a.ctx.timezone) })).rejects.toThrow("amanhã");

    const after = await routineOverview(a.ctx);
    expect(after.returns).toMatchObject([{ name: "Contato Um", when: "next" }]);
    // Adiada sai da lista até o dia; a urgente continua.
    expect(after.pending.map((p) => p.id)).toEqual([urgent.item.id]);
    expect(await db.whatsappMessage.count({ where: { organizationId: a.org.id } })).toBe(0);

    const [run] = await runHistory(a.ctx);
    expect(run).toMatchObject({ analyzed: 3, resolved: 1 });
    expect(run!.items).toHaveLength(3);
  });

  it("exige whatsapp:manage e esconde conversa de processo sigiloso", async () => {
    const a = await setup("rotina-sigilo");
    const secret = await a.add("Contato Reservado", "5571999990004", { confidential: true });
    await db.whatsappFollowUp.create({ data: { organizationId: a.org.id, conversationId: secret.conv.id, assigneeId: a.ctx.userId, dueAt: new Date(), note: "nota reservada" } });
    const lawyer = await addMember(a.org.id, "LAWYER", "adv");
    await expect(routineOverview(lawyer.ctx)).rejects.toThrow();
    await expect(runHistory(lawyer.ctx)).rejects.toThrow();

    // Coordenação com whatsapp:manage, mas sem acesso ao processo sigiloso.
    const manager = { ...lawyer.ctx, permissions: new Set([...a.ctx.permissions].filter((p) => p !== "organization:manage")) } as typeof lawyer.ctx;
    const o = await routineOverview(manager);
    expect(o.text).not.toContain("Contato Reservado");
    expect(o.returns).toHaveLength(0);
    expect((await runHistory(manager))[0]!.items).toHaveLength(0);
    expect((await postponeItems(manager, { itemIds: [secret.item.id], day: addDays(todayYmd(manager.timezone), 1) })).done).toBe(0);
  });
});
