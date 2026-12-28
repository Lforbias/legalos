import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { changePreStage, createCase, getCase, listCaseEvents, listCases, promoteToJudicial, updateCase } from "@/server/services/case.service";
import { convertLead, createLead, getLead, listLeadCases, openPreCaseForLead } from "@/server/services/crm.service";
import { makeOrgWithOwner } from "./helpers";

const lead = (name: string, extra: Record<string, string> = {}) => ({ name, type: "PERSON" as const, email: "", phone: "", source: "", interest: "", estimatedValue: "", ownerId: "", nextActionDate: "", notes: "", ...extra });
const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };
// Números CNJ válidos (dígito verificador conferido).
const CNJ_A = "0000001-68.2026.8.26.0100";
const CNJ_B = "0000002-53.2026.8.26.0100";
const promote = (number: string, extra: Record<string, string> = {}) => ({ number, court: "TJSP", courtUnit: "1ª Vara Cível", courtState: "sp", distributedAt: "2026-11-30", ...extra });

describe("pré-processual: CRM → caso pré-processual → processo judicial", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;

  beforeAll(async () => {
    A = await makeOrgWithOwner("pre-a");
    B = await makeOrgWithOwner("pre-b");
  });

  it("fechar o lead abre o caso pré-processual ligado ao cliente e ao lead", async () => {
    const l = await createLead(A.ctx, lead("Maria Pré", { interest: "Cobrança indevida do banco" }));
    const res = await convertLead(A.ctx, l.id, "", undefined, { title: "Cobrança indevida do banco", area: "Consumidor", subject: "" });
    expect(res.caseId).toBeTruthy();
    const c = await getCase(A.ctx, res.caseId!);
    expect(c.nature).toBe("CASE");
    expect(c.preStage).toBe("TRIAGEM");
    expect(c.leadId).toBe(l.id);
    expect(c.lead?.name).toBe("Maria Pré");
    expect(c.area).toBe("Consumidor");
    expect(c.parties).toHaveLength(1);
    expect(c.parties[0]).toMatchObject({ clientId: res.clientId, isOurClient: true, role: "PLAINTIFF" });
    expect(c.members.find((m) => m.role === "RESPONSIBLE")?.userId).toBe(A.owner.id);
    const events = await listCaseEvents(A.ctx, c.id);
    expect(events.some((e) => e.title === "Caso pré-processual aberto a partir do CRM")).toBe(true);
    const { lead: after } = await getLead(A.ctx, l.id);
    expect(after.stage).toBe("WON");
    expect(after.activities.some((a) => a.body.includes("Caso pré-processual aberto"))).toBe(true);
    expect((await listLeadCases(A.ctx, l.id)).map((x) => x.id)).toEqual([c.id]);
  });

  it("título curto é recusado e nada é criado (nem o cliente)", async () => {
    const l = await createLead(A.ctx, lead("Título curto"));
    const before = await db.client.count({ where: { organizationId: A.org.id } });
    await expect(convertLead(A.ctx, l.id, "", undefined, { title: "x", area: "", subject: "" })).rejects.toBeTruthy();
    expect(await db.client.count({ where: { organizationId: A.org.id } })).toBe(before);
    expect((await getLead(A.ctx, l.id)).lead.stage).toBe("NEW");
  });

  it("converter sem abrir caso continua funcionando como antes", async () => {
    const l = await createLead(A.ctx, lead("Só cliente"));
    const res = await convertLead(A.ctx, l.id, "");
    expect(res.caseId).toBeNull();
    expect(await listLeadCases(A.ctx, l.id)).toEqual([]);
  });

  it("lead já ganho pode abrir caso depois; lead aberto não", async () => {
    const open = await createLead(A.ctx, lead("Ainda negociando"));
    await expect(openPreCaseForLead(A.ctx, open.id, { title: "Caso futuro", area: "", subject: "" })).rejects.toBeInstanceOf(ValidationError);
    const won = await createLead(A.ctx, lead("Ganho antes"));
    await convertLead(A.ctx, won.id, "");
    const { caseId } = await openPreCaseForLead(A.ctx, won.id, { title: "Revisão de aposentadoria", area: "Previdenciário", subject: "" });
    expect((await getCase(A.ctx, caseId)).leadId).toBe(won.id);
    await expect(openPreCaseForLead(B.ctx, won.id, { title: "Outro escritório", area: "", subject: "" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("etapas: muda, registra na linha do tempo e 'resolvido sem ação' encerra o caso", async () => {
    const c = await createCase(A.ctx, { ...caseBase, title: "Notificação ao condomínio" });
    expect(c.preStage).toBe("TRIAGEM");
    await changePreStage(A.ctx, c.id, "NOTIFICACAO");
    let fresh = await getCase(A.ctx, c.id);
    expect(fresh.preStage).toBe("NOTIFICACAO");
    const events = await listCaseEvents(A.ctx, c.id);
    expect(events.some((e) => e.kind === "PRE_STAGE_CHANGED" && e.title.includes("Notificação extrajudicial"))).toBe(true);
    await changePreStage(A.ctx, c.id, "RESOLVIDO_SEM_ACAO");
    fresh = await getCase(A.ctx, c.id);
    expect(fresh.status).toBe("CLOSED");
    await expect(changePreStage(B.ctx, c.id, "TRIAGEM")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("processo judicial não tem etapa pré-processual", async () => {
    const j = await createCase(A.ctx, { ...caseBase, title: "Já judicial", number: CNJ_A });
    expect(j.nature).toBe("JUDICIAL");
    expect(j.preStage).toBeNull();
    await expect(changePreStage(A.ctx, j.id, "NEGOCIACAO")).rejects.toBeInstanceOf(ValidationError);
    await expect(promoteToJudicial(A.ctx, j.id, promote(CNJ_B))).rejects.toBeInstanceOf(ValidationError);
  });

  it("converter em processo judicial preserva o cadastro, grava CNJ e data, e reabre se estava encerrado", async () => {
    const l = await createLead(A.ctx, lead("Vai virar ação"));
    const { caseId } = await convertLead(A.ctx, l.id, "", undefined, { title: "Indenização por negativação", area: "Consumidor", subject: "" });
    await changePreStage(A.ctx, caseId!, "RESOLVIDO_SEM_ACAO");
    await expect(promoteToJudicial(A.ctx, caseId!, promote("123"))).rejects.toBeTruthy();
    await expect(promoteToJudicial(A.ctx, caseId!, promote(CNJ_A))).rejects.toBeInstanceOf(ConflictError); // número já usado
    await promoteToJudicial(A.ctx, caseId!, promote(CNJ_B));
    const c = await getCase(A.ctx, caseId!);
    expect(c.nature).toBe("JUDICIAL");
    expect(c.number).toBe(CNJ_B);
    expect(c.judicializedAt).toBeInstanceOf(Date);
    expect(c.status).toBe("ACTIVE");
    expect(c).toMatchObject({ court: "TJSP", courtUnit: "1ª Vara Cível", courtState: "SP", leadId: l.id, title: "Indenização por negativação" });
    expect(c.parties).toHaveLength(1);
    const events = await listCaseEvents(A.ctx, c.id);
    expect(events.some((e) => e.kind === "JUDICIALIZED")).toBe(true);
    expect(events.some((e) => e.title === "Caso pré-processual aberto a partir do CRM")).toBe(true);
    const listed = await listCases(A.ctx, { nature: "JUDICIAL", q: "negativação" });
    expect(listed.items.map((x) => x.id)).toContain(c.id);
  });

  it("informar CNJ pela edição também marca a conversão na linha do tempo", async () => {
    const c = await createCase(A.ctx, { ...caseBase, title: "Editado para judicial" });
    const { clientId: _c, clientRole: _r, ...edit } = caseBase;
    await updateCase(A.ctx, c.id, { ...edit, title: "Editado para judicial", number: "0000003-38.2026.8.26.0100" });
    const fresh = await getCase(A.ctx, c.id);
    expect(fresh.nature).toBe("JUDICIAL");
    expect(fresh.judicializedAt).toBeInstanceOf(Date);
    expect((await listCaseEvents(A.ctx, c.id)).some((e) => e.kind === "JUDICIALIZED")).toBe(true);
  });
});
