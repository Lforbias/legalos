import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { getHearingSheet, meetingLink, saveHearingPrep } from "@/server/services/hearing-prep.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const at = (day: string) => new Date(`${day}T13:00:00Z`);
const input = { claims: "Horas extras", evidence: "Cartões de ponto", settlementFloor: "12.500,00", witnesses: [{ name: "Ana", phone: "11988887777", confirmed: true }], version: "" };

async function setup(name: string, extra: Record<string, unknown> = {}) {
  const a = await makeOrgWithOwner(name);
  const org = a.org.id;
  const client = await db.client.create({ data: { organizationId: org, type: "PERSON", name: "Maria", phone: "11999990000" } });
  const kase = await db.case.create({ data: { organizationId: org, title: "Maria x Loja", ...extra } });
  await db.caseParty.create({ data: { organizationId: org, caseId: kase.id, clientId: client.id, name: "Maria", role: "PLAINTIFF", isOurClient: true } });
  const make = (day: string) => db.agendaEvent.create({ data: { organizationId: org, title: "Instrução", kind: "HEARING", startsAt: at(day), caseId: kase.id, location: "Sala virtual: https://meet.example/abc." } });
  return { a, org, kase, make, event: await make("2031-03-10") };
}

describe("Modo Audiência", () => {
  it("junta o que há do processo, guarda as anotações e não cria nem envia nada", async () => {
    const { a, org, kase, make, event } = await setup("modo");
    await db.caseEvent.create({ data: { organizationId: org, caseId: kase.id, source: "IMPORTED", kind: "X", title: "Audiência designada" } });
    await db.caseEvent.create({ data: { organizationId: org, caseId: kase.id, source: "AUTOMATIC", kind: "Y", title: "Registro do sistema" } });
    const empty = await getHearingSheet(a.ctx, event.id);
    expect(empty).toMatchObject({ link: "https://meet.example/abc", client: { name: "Maria" }, copiedFrom: null, canEdit: true, prep: { claims: "", witnesses: [], version: "" } });
    expect(empty.movements.map((m) => m.title)).toEqual(["Audiência designada"]);

    await saveHearingPrep(a.ctx, event.id, input);
    const saved = await getHearingSheet(a.ctx, event.id);
    expect(saved.prep).toMatchObject({ claims: "Horas extras", settlementFloor: "12500,00", witnesses: [{ name: "Ana", confirmed: true }] });
    // quem abriu antes não sobrescreve
    await expect(saveHearingPrep(a.ctx, event.id, input)).rejects.toThrow("Outra pessoa salvou");
    await saveHearingPrep(a.ctx, event.id, { ...input, settlementFloor: saved.prep.settlementFloor, version: saved.prep.version });
    await expect(saveHearingPrep(a.ctx, event.id, { ...input, settlementFloor: "doze mil" })).rejects.toThrow("Piso de acordo inválido");

    // mudou a data: a testemunha precisa confirmar de novo
    await db.agendaEvent.update({ where: { id: event.id }, data: { startsAt: at("2031-03-12") } });
    expect((await getHearingSheet(a.ctx, event.id)).prep.witnesses[0]!.confirmed).toBe(false);
    // nova audiência do mesmo processo parte das anotações da anterior, sem gravar
    const next = await make("2031-05-02");
    const copy = await getHearingSheet(a.ctx, next.id);
    expect(copy).toMatchObject({ copiedFrom: "2031-03-12", prep: { claims: "Horas extras", version: "", witnesses: [{ confirmed: false }] } });
    expect(await db.hearingPrep.count({ where: { organizationId: org } })).toBe(1);
    expect(await db.task.count({ where: { organizationId: org } })).toBe(0);
    expect(await db.whatsappMessage.count({ where: { organizationId: org } })).toBe(0);
  });

  it("respeita permissão, sigilo do processo e separação entre escritórios", async () => {
    const { a, org, event } = await setup("sigilo-modo", { confidential: true });
    const b = await makeOrgWithOwner("alheio-modo");
    await saveHearingPrep(a.ctx, event.id, input);
    const lawyer = await addMember(org, "LAWYER");
    for (const ctx of [lawyer.ctx, b.ctx]) {
      await expect(getHearingSheet(ctx, event.id)).rejects.toThrow("não encontrado");
      await expect(saveHearingPrep(ctx, event.id, input)).rejects.toThrow("não encontrado");
    }
    const finance = await addMember(org, "FINANCE");
    await expect(getHearingSheet(finance.ctx, event.id)).rejects.toThrow();

    const open = await setup("papeis-modo");
    await saveHearingPrep(open.a.ctx, open.event.id, input);
    const assistant = await addMember(open.org, "ASSISTANT");
    const seen = await getHearingSheet(assistant.ctx, open.event.id);
    expect(seen).toMatchObject({ canEdit: false, prep: { claims: "Horas extras", settlementFloor: "" } });
    await expect(saveHearingPrep(assistant.ctx, open.event.id, input)).rejects.toThrow();
  });

  it("acha o link só quando há um endereço http", () => {
    expect(meetingLink("Fórum, sala 3", "javascript:alert(1)")).toBeNull();
    expect(meetingLink(null, "entrar (https://zoom.us/j/1)")).toBe("https://zoom.us/j/1");
  });
});
