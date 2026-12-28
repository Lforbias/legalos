import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { cancelSettlement, createSettlement, listCaseSettlements, runSettlementAlerts, setInstallmentPaid } from "@/server/services/settlement.service";
import { addMember, makeOrgWithOwner } from "./helpers";

async function setup(label: string, confidential = false) {
  const a = await makeOrgWithOwner(label);
  const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Fulano x Empresa", confidential } });
  const input = {
    caseId: kase.id, clientId: "", responsibleId: a.ctx.userId,
    parcels: [{ dueDate: "2026-01-10", amount: "333,34" }, { dueDate: "2026-02-10", amount: "333,33" }, { dueDate: "2026-03-10", amount: "333,33" }],
    penaltyPercent: "50", penaltyBase: "PARCELA" as const, reportDays: "5", notes: "", feePercent: "30",
  };
  return { ...a, kase, input };
}

describe("Acordo vigiado", () => {
  it("cria parcelas, tarefas e honorários exatos; baixa conclui a tarefa; alerta uma vez e de novo perto do prazo", async () => {
    const a = await setup("acordo");
    await createSettlement(a.ctx, a.input);
    await expect(createSettlement(a.ctx, a.input)).rejects.toThrow("mesmas parcelas");
    const org = a.org.id;
    const tasks = await db.task.findMany({ where: { organizationId: org }, orderBy: { dueDate: "asc" } });
    expect(tasks).toHaveLength(3);
    expect(tasks[0]!.assigneeId).toBe(a.ctx.userId);
    const fees = await db.financeEntry.findMany({ where: { organizationId: org }, orderBy: { dueDate: "asc" } });
    expect(fees.map((f) => f.amount.toFixed(2))).toEqual(["100.00", "100.00", "100.00"]);
    expect(fees.every((f) => f.type === "FEE" && f.caseId === a.kase.id)).toBe(true);

    const at = (d: string) => new Date(`${d}T15:00:00Z`);
    const [s] = await listCaseSettlements(a.ctx, a.kase.id, at("2026-02-11"));
    expect(s).toMatchObject({ total: 100_000n, overdueCents: 66_667n, penaltyCents: 33_334n });
    await setInstallmentPaid(a.ctx, s!.parcels[0]!.id, "2026-01-10");
    expect((await db.task.findUniqueOrThrow({ where: { id: tasks[0]!.id } })).status).toBe("DONE");

    expect(await runSettlementAlerts(at("2026-02-10"))).toEqual({ alerts: 0 });
    expect(await runSettlementAlerts(at("2026-02-11"))).toEqual({ alerts: 1 });
    expect(await runSettlementAlerts(at("2026-02-12"))).toEqual({ alerts: 0 });
    // prazo de 5 dias termina em 15/02: a 2 dias dele, avisa de novo
    expect(await runSettlementAlerts(at("2026-02-13"))).toEqual({ alerts: 1 });
    expect(await runSettlementAlerts(at("2026-02-14"))).toEqual({ alerts: 0 });
    const n = await db.notification.findMany({ where: { organizationId: org, kind: { startsWith: "settlement." } }, orderBy: { createdAt: "asc" } });
    expect(n.map((x) => x.kind)).toEqual(["settlement.overdue", "settlement.deadline"]);
    expect(n[0]!.body).toContain("Multa calculada");
    // nada foi enviado a ninguém de fora
    expect(await db.whatsappMessage.count({ where: { organizationId: org } })).toBe(0);

    await cancelSettlement(a.ctx, s!.id);
    expect(await listCaseSettlements(a.ctx, a.kase.id)).toEqual([]);
    expect(await db.task.count({ where: { organizationId: org, deletedAt: null } })).toBe(1);
  });

  it("respeita permissão, sigilo e separação entre escritórios", async () => {
    const a = await setup("sigilo-acordo", true);
    const b = await makeOrgWithOwner("alheio-acordo");
    const lawyer = await addMember(a.org.id, "LAWYER");
    await expect(createSettlement(lawyer.ctx, a.input)).rejects.toThrow("não encontrado");
    await expect(createSettlement(b.ctx, a.input)).rejects.toThrow("não encontrado");
    await expect(createSettlement(a.ctx, { ...a.input, responsibleId: lawyer.ctx.userId })).rejects.toThrow("sigiloso");
    await expect(createSettlement(a.ctx, { ...a.input, responsibleId: b.ctx.userId })).rejects.toThrow();
    const noTasks = { ...a.ctx, permissions: new Set([...a.ctx.permissions].filter((x) => x !== "tasks:write")) };
    await expect(createSettlement(noTasks, a.input)).rejects.toThrow();
    const noFinance = { ...a.ctx, permissions: new Set([...a.ctx.permissions].filter((x) => x !== "finance:write")) };
    await expect(createSettlement(noFinance, a.input)).rejects.toThrow();
    expect(await db.settlement.count({ where: { organizationId: a.org.id } })).toBe(0);

    await createSettlement(a.ctx, { ...a.input, feePercent: "" });
    expect(await db.financeEntry.count({ where: { organizationId: a.org.id } })).toBe(0);
    const [s] = await listCaseSettlements(a.ctx, a.kase.id);
    for (const ctx of [lawyer.ctx, b.ctx]) {
      await expect(listCaseSettlements(ctx, a.kase.id)).rejects.toThrow("não encontrado");
      await expect(setInstallmentPaid(ctx, s!.parcels[0]!.id, "2026-01-10")).rejects.toThrow(/não encontrad/);
      await expect(cancelSettlement(ctx, s!.id)).rejects.toThrow(/não encontrado/);
    }
    // responsável que perdeu o acesso ao sigiloso não recebe o aviso; vai para quem administra
    await db.settlement.update({ where: { id: s!.id }, data: { responsibleId: lawyer.ctx.userId } });
    await runSettlementAlerts();
    const got = await db.notification.findMany({ where: { organizationId: a.org.id, kind: { startsWith: "settlement." } } });
    expect(new Set(got.map((x) => x.userId))).toEqual(new Set([a.ctx.userId]));
  });
});
