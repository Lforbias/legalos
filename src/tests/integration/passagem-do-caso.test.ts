import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { getCase } from "@/server/services/case.service";
import { acceptIntake, answerIntake, cancelIntake, caseIntakes, dueAfter, intakeQueue, returnIntake, runIntakeEscalations, sendIntake } from "@/server/services/case-intake.service";
import { addMember, makeOrgWithOwner } from "./helpers";

async function setup(label: string, confidential = false) {
  const a = await makeOrgWithOwner(label);
  const seller = await addMember(a.org.id, "LAWYER", "vendedor");
  const lawyer = await addMember(a.org.id, "LAWYER", "advogado");
  const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Rescisão", nature: "CASE", preStage: "TRIAGEM", status: "ACTIVE", confidential } });
  await db.caseMember.create({ data: { organizationId: a.org.id, caseId: kase.id, userId: seller.user.id, role: "RESPONSIBLE" } });
  const input = { lawyerId: lawyer.user.id, told: "Foi demitida sem receber.", promised: "Ligar na sexta." };
  return { ...a, seller, lawyer, kase, input };
}

const roles = async (caseId: string) => Object.fromEntries((await db.caseMember.findMany({ where: { caseId } })).map((m) => [m.userId, m.role]));
const notices = (userId: string, kind = "case.intake") => db.notification.findMany({ where: { userId, kind }, orderBy: { createdAt: "asc" } });

describe("Passagem do caso ao advogado", () => {
  it("conta 2 dias úteis, pulando fim de semana e feriado", () => {
    expect(dueAfter("2027-01-04")).toBe("2027-01-06");
    expect(dueAfter("2027-01-08")).toBe("2027-01-12");
    expect(dueAfter("2026-12-31")).toBe("2027-01-05");
  });

  it("quem fechou continua responsável até o aceite; pedir o que falta volta e é reenviado", async () => {
    const a = await setup("pass-fluxo");
    const row = await sendIntake(a.seller.ctx, a.kase.id, a.input);
    expect(await roles(a.kase.id)).toEqual({ [a.seller.user.id]: "RESPONSIBLE", [a.lawyer.user.id]: "COLLABORATOR" });
    expect((await notices(a.lawyer.user.id))[0]!.link).toBe(`/processos/${a.kase.id}#passagem`);
    expect((await intakeQueue(a.lawyer.ctx)).toAccept.map((i) => i.id)).toEqual([row.id]);
    await expect(sendIntake(a.seller.ctx, a.kase.id, a.input)).rejects.toThrow(/já está aguardando/);
    await expect(acceptIntake(a.seller.ctx, row.id)).rejects.toThrow(/Só quem recebeu/);
    await expect(acceptIntake(a.ctx, row.id)).rejects.toThrow(/Só quem recebeu/);
    await expect(returnIntake(a.lawyer.ctx, row.id, "missing", " ")).rejects.toThrow();

    await returnIntake(a.lawyer.ctx, row.id, "missing", "Falta a data da demissão.");
    expect((await intakeQueue(a.seller.ctx)).toComplete.map((i) => i.reason)).toEqual(["Falta a data da demissão."]);
    await expect(acceptIntake(a.lawyer.ctx, row.id)).rejects.toThrow(/mudou/);
    await answerIntake(a.seller.ctx, row.id, "Demitida em 10/12.");
    expect((await caseIntakes(a.lawyer.ctx, a.kase.id))[0]!.told).toContain("Demitida em 10/12.");

    await acceptIntake(a.lawyer.ctx, row.id);
    expect(await roles(a.kase.id)).toEqual({ [a.seller.user.id]: "COLLABORATOR", [a.lawyer.user.id]: "RESPONSIBLE" });
    expect((await notices(a.seller.user.id)).at(-1)!.title).toMatch(/aceitou o caso/);
    expect((await intakeQueue(a.ctx)).others).toEqual([]);
  });

  it("recusa e cancelamento tiram o advogado da equipe e mantêm o responsável", async () => {
    const a = await setup("pass-recusa", true);
    const first = await sendIntake(a.seller.ctx, a.kase.id, a.input);
    expect((await getCase(a.lawyer.ctx, a.kase.id)).id).toBe(a.kase.id);
    await returnIntake(a.lawyer.ctx, first.id, "refuse", "Há conflito de interesse.");
    await expect(getCase(a.lawyer.ctx, a.kase.id)).rejects.toThrow(/não encontrado/);
    expect(await roles(a.kase.id)).toEqual({ [a.seller.user.id]: "RESPONSIBLE" });

    const second = await sendIntake(a.seller.ctx, a.kase.id, a.input);
    await expect(cancelIntake(a.lawyer.ctx, second.id)).rejects.toThrow(/Só quem enviou/);
    await cancelIntake(a.seller.ctx, second.id);
    expect(await roles(a.kase.id)).toEqual({ [a.seller.user.id]: "RESPONSIBLE" });
  });

  it("sem resposta depois do prazo, o dono é avisado uma única vez", async () => {
    const a = await setup("pass-atraso");
    await sendIntake(a.seller.ctx, a.kase.id, a.input, new Date("2027-01-04T15:00:00Z"));
    await runIntakeEscalations(new Date("2027-01-06T20:00:00Z")); // ainda é o último dia
    expect(await notices(a.owner.id, "case.intake_late")).toHaveLength(0);
    await runIntakeEscalations(new Date("2027-01-07T12:00:00Z"));
    await runIntakeEscalations(new Date("2027-01-08T12:00:00Z"));
    expect(await notices(a.owner.id, "case.intake_late")).toHaveLength(1);
    expect(await notices(a.seller.user.id, "case.intake_late")).toHaveLength(0);
  });

  it("sigilo, permissão e separação entre escritórios", async () => {
    const a = await setup("pass-a", true);
    const b = await setup("pass-b");
    const outsider = await addMember(a.org.id, "LAWYER", "fora");
    await expect(sendIntake(outsider.ctx, a.kase.id, a.input)).rejects.toThrow(/não encontrado/);
    await expect(sendIntake(b.ctx, a.kase.id, b.input)).rejects.toThrow(/não encontrado/);
    await expect(sendIntake(a.seller.ctx, a.kase.id, b.input)).rejects.toThrow(/advogado ativo/);
    await expect(sendIntake({ ...a.seller.ctx, permissions: new Set(["cases:read"]) }, a.kase.id, a.input)).rejects.toThrow();

    const row = await sendIntake(a.seller.ctx, a.kase.id, a.input);
    await expect(acceptIntake(b.lawyer.ctx, row.id)).rejects.toThrow(/não encontrada/);
    await expect(cancelIntake(b.ctx, row.id)).rejects.toThrow(/não encontrada/);
    await expect(caseIntakes(outsider.ctx, a.kase.id)).rejects.toThrow(/não encontrado/);
    await expect(caseIntakes(b.ctx, a.kase.id)).rejects.toThrow(/não encontrado/);
    expect((await intakeQueue(outsider.ctx)).others).toEqual([]);
    expect((await intakeQueue(b.ctx)).others).toEqual([]);
    expect((await intakeQueue(a.ctx)).others).toHaveLength(1);
  });
});
