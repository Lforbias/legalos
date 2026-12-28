import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { changeCaseStatus, changePreStage, closeCase, getClosing } from "@/server/services/case.service";
import { closeClock, confirmClock, listClocks, recordFact, syncLimitationAlerts, urgentClocks } from "@/server/services/limitation.service";
import { createLead } from "@/server/services/crm.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const LEAD = { name: "Fulano", type: "PERSON" as const, email: "", phone: "", source: "", interest: "", estimatedValue: "", ownerId: "", nextActionDate: "", notes: "" };

describe("Relógio da prescrição", () => {
  it("sugere, exige advogado para confirmar, avisa uma vez e perde a confirmação se o fato muda", async () => {
    const a = await makeOrgWithOwner("presc");
    const without = (p: string) => ({ ...a.ctx, permissions: new Set([...a.ctx.permissions].filter((x) => x !== p)) });
    const lead = await createLead(a.ctx, LEAD);
    const today = todayYmd(a.ctx.timezone);
    const factDate = `${Number(today.slice(0, 4)) - 2}${addDays(today, 20).slice(4)}`.replace("-02-29", "-02-28");
    const fact = { factKind: "TERMINATION", factDate, factNote: "" };
    const clock = await recordFact(a.ctx, { leadId: lead.id }, fact);
    let [view] = await listClocks(a.ctx, { leadIds: [lead.id] });
    expect(view).toMatchObject({ confirmed: false, deadline: null });
    expect(view!.text).toContain("a confirmar");
    expect(await urgentClocks(a.ctx)).toHaveLength(1);

    await expect(confirmClock(without("deadlines:validate"), clock.id, { deadline: today })).rejects.toThrow();
    await expect(confirmClock(a.ctx, clock.id, { deadline: "1999-01-01" })).rejects.toThrow("anterior");
    await confirmClock(a.ctx, clock.id, { deadline: addDays(today, 14), basis: "aviso conferido" });
    [view] = await listClocks(a.ctx, { leadIds: [lead.id] });
    expect(view!.text).toBe("Faltam 14 dias para ajuizar");

    expect(await syncLimitationAlerts(a.ctx)).toBe(1);
    expect(await syncLimitationAlerts(a.ctx)).toBe(0);

    await recordFact(a.ctx, { clockId: clock.id }, { ...fact, factDate: addDays(factDate, 1) });
    [view] = await listClocks(a.ctx, { leadIds: [lead.id] });
    expect(view!.confirmed).toBe(false);

    await expect(closeClock(a.ctx, clock.id, { kind: "DISMISSED" })).rejects.toThrow("não se aplica");
    await closeClock(a.ctx, clock.id, { kind: "FILED" });
    expect(await urgentClocks(a.ctx)).toEqual([]);
  });

  it("respeita sigilo do processo e separação entre escritórios", async () => {
    const a = await makeOrgWithOwner("presc-sigilo");
    const b = await makeOrgWithOwner("presc-alheio");
    const lawyer = await addMember(a.org.id, "LAWYER");
    const lead = await createLead(a.ctx, LEAD);
    const clock = await recordFact(a.ctx, { leadId: lead.id }, { factKind: "TERMINATION", factDate: "2025-01-10" });
    await db.case.create({ data: { organizationId: a.org.id, title: "Sigiloso", confidential: true, leadId: lead.id } });
    const fact = { factKind: "TERMINATION", factDate: "2025-01-10" };
    expect(await listClocks(lawyer.ctx, { leadIds: [lead.id] })).toEqual([]);
    await expect(confirmClock(lawyer.ctx, clock.id, { deadline: "2027-01-10" })).rejects.toThrow("não encontrado");
    await expect(recordFact(lawyer.ctx, { leadId: lead.id }, fact)).rejects.toThrow("não encontrada");
    expect(await listClocks(b.ctx)).toEqual([]);
    await expect(confirmClock(b.ctx, clock.id, { deadline: "2027-01-10" })).rejects.toThrow("não encontrado");
    await expect(recordFact(b.ctx, { leadId: lead.id }, fact)).rejects.toThrow("não encontrada");
    expect(await listClocks(a.ctx)).toHaveLength(1);
  });
});

async function setupCase(label: string, confidential = false) {
  const a = await makeOrgWithOwner(label);
  const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Fulano x Empresa", confidential, nature: "CASE", preStage: "TRIAGEM" } });
  return { ...a, kase };
}

describe("Porta de saída", () => {
  it("lista as pontas soltas, não deixa fechar por nenhum caminho sem motivo e registra o motivo", async () => {
    const a = await setupCase("saida");
    const org = a.org.id;
    await db.task.create({ data: { organizationId: org, title: "Devolver CTPS", caseId: a.kase.id } });
    await db.financeEntry.create({ data: { organizationId: org, kind: "RECEIVABLE", type: "EXPENSE", description: "Custas", amount: "50.00", issueDate: new Date("2026-01-01"), dueDate: new Date("2026-02-01"), caseId: a.kase.id } });
    await expect(changeCaseStatus(a.ctx, a.kase.id, "CLOSED")).rejects.toThrow("pontas soltas");
    await expect(changeCaseStatus(a.ctx, a.kase.id, "ARCHIVED")).rejects.toThrow("pontas soltas");
    await expect(changePreStage(a.ctx, a.kase.id, "RESOLVIDO_SEM_ACAO")).rejects.toThrow("pontas soltas");
    await expect(closeCase(a.ctx, a.kase.id, "CLOSED", { originals: "NONE", originalsNote: "", reason: "" })).rejects.toThrow("motivo");
    const { ends } = await getClosing(a.ctx, a.kase.id);
    expect(ends.map((e) => [e.key, e.count])).toEqual([["finance", 1], ["tasks", 1]]);
    await closeCase(a.ctx, a.kase.id, "CLOSED", { originals: "STILL_HERE", originalsNote: "CTPS", reason: "cliente busca na sexta" });
    expect((await db.case.findUniqueOrThrow({ where: { id: a.kase.id } })).status).toBe("CLOSED");
    const event = await db.caseEvent.findFirstOrThrow({ where: { caseId: a.kase.id, kind: "STATUS_CHANGED" } });
    expect(event.description).toContain("cliente busca na sexta");
    expect(event.description).toContain("CTPS");
  });

  it("sem pendência fecha sem motivo; respeita permissão, sigilo, escritório e esconde valores de quem não vê o financeiro", async () => {
    const a = await setupCase("saida-sigilo", true);
    const b = await makeOrgWithOwner("saida-alheio");
    const lawyer = await addMember(a.org.id, "LAWYER");
    const reader = { ...a.ctx, permissions: new Set([...a.ctx.permissions].filter((x) => x !== "cases:write")) };
    const input = { originals: "NONE" as const, originalsNote: "", reason: "" };
    await expect(closeCase(lawyer.ctx, a.kase.id, "CLOSED", input)).rejects.toThrow("não encontrado");
    await expect(closeCase(b.ctx, a.kase.id, "CLOSED", input)).rejects.toThrow("não encontrado");
    await expect(closeCase(reader, a.kase.id, "CLOSED", input)).rejects.toThrow();
    await db.case.update({ where: { id: a.kase.id }, data: { confidential: false } });
    await db.financeEntry.create({ data: { organizationId: a.org.id, kind: "RECEIVABLE", description: "Segredo", amount: "10.00", issueDate: new Date("2026-01-01"), dueDate: new Date("2026-02-01"), caseId: a.kase.id } });
    const noFinance = { ...lawyer.ctx, permissions: new Set([...lawyer.ctx.permissions].filter((p) => !p.startsWith("finance:"))) };
    const { ends } = await getClosing(noFinance, a.kase.id);
    expect(ends).toMatchObject([{ key: "finance", count: 1, items: null }]);
    await db.financeEntry.updateMany({ where: { organizationId: a.org.id }, data: { status: "PAID", paidAmount: "10.00" } });
    await closeCase(a.ctx, a.kase.id, "CLOSED", input);
    await expect(closeCase(a.ctx, a.kase.id, "CLOSED", input)).rejects.toThrow("já está");
  });
});
