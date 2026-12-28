import { describe, it, expect } from "vitest";
import { makeOrgWithOwner } from "./helpers";
import { db } from "@/lib/db/client";
import { listCases } from "@/server/services/case.service";
import { getIndicators } from "@/server/services/insights.service";
import { listActivities } from "@/server/services/activity.service";

describe("Cartões do Jurídico: o número bate com a lista que o cartão abre", () => {
  it("processos meus/parados e indicadores do escritório", async () => {
    const a = await makeOrgWithOwner("cartoes");
    const me = a.ctx.userId;
    const mine = await db.case.create({ data: { organizationId: a.org.id, title: "Meu processo", status: "ACTIVE" } });
    const other = await db.case.create({ data: { organizationId: a.org.id, title: "Processo de outra pessoa", status: "ACTIVE" } });
    await db.caseMember.create({ data: { organizationId: a.org.id, caseId: mine.id, userId: me, role: "COLLABORATOR" } });
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId: mine.id, source: "INTERNAL", kind: "NOTE", title: "recente", occurredAt: new Date() } });

    const ids = async (f: Parameters<typeof listCases>[1]) => (await listCases(a.ctx, { acervo: "all", status: "ACTIVE", ...f })).items.map((c) => c.id).sort();
    expect(await ids({ memberId: me })).toEqual([mine.id]);
    expect(await ids({})).toEqual([mine.id, other.id].sort());
    // parado = sem movimentação nos últimos 7 dias: só o que nunca teve andamento recente
    expect(await ids({ idleDays: 7 })).toEqual([other.id]);

    const ind = await getIndicators(a.ctx);
    expect(ind.office.cases).toBe(2);
    expect(ind.mine.cases).toBe(1);
    expect(ind.movement?.windows[0]?.without).toBe((await ids({ idleDays: 7 })).length);

    // tarefas/prazos: o cartão (escritório e meus) é igual à Agenda "a concluir" sem limite de data
    await db.task.createMany({ data: [
      { organizationId: a.org.id, title: "Minha sem data", assigneeId: me },
      { organizationId: a.org.id, title: "Minha atrasada", assigneeId: me, dueDate: new Date("2020-01-02T00:00:00Z") },
      { organizationId: a.org.id, title: "De outra pessoa" },
    ] });
    const ind2 = await getIndicators(a.ctx);
    const tasks = (f: object) => listActivities(a.ctx, { types: ["TASK"], status: "open", ...f }).then((r) => r.items);
    expect((await tasks({})).length).toBe(ind2.office.tasksOpen);
    expect((await tasks({ assigneeId: me })).length).toBe(ind2.mine.tasksOpen);
    expect((await tasks({ assigneeId: me, to: "2025-12-31" })).length).toBe(ind2.mine.tasksOverdue);
  });
});
