import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { feeForecast, stageOf } from "@/server/services/fee-forecast.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const ev = (title: string) => ({ title, description: null });

describe("previsão de recebimentos pelos andamentos", () => {
  it("lê o resultado pelo lado do nosso cliente", () => {
    expect(stageOf([ev("Julgado procedente o pedido")], "PLAINTIFF")).toBe("sentenca_favoravel");
    expect(stageOf([ev("Julgado improcedente o pedido")], "PLAINTIFF")).toBe("sentenca_desfavoravel");
    expect(stageOf([ev("Julgado improcedente o pedido")], "DEFENDANT")).toBe("sentenca_favoravel");
    expect(stageOf([ev("Julgado procedente o pedido"), ev("Transitado em julgado")], "PLAINTIFF")).toBe("transito");
    expect(stageOf([ev("Homologado o acordo")], null)).toBe("acordo");
    expect(stageOf([ev("Expedido alvará de levantamento")], null)).toBe("alvara");
    expect(stageOf([ev("Conclusos para sentença")], null)).toBe("sem_marco");
  });

  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("fee-fc");
    const cl = await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria Souza" } });
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Banco", number: "1000999-43.2026.5.02.0001", claimValue: "100000.00", createdById: A.ctx.userId } });
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId: c.id, clientId: cl.id, name: "Maria Souza", role: "PLAINTIFF", isOurClient: true } });
    await db.caseEvent.create({ data: { organizationId: A.org.id, caseId: c.id, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Expedido alvará de levantamento", occurredAt: new Date(), externalKey: "court:f:1" } });
    await db.feeContract.create({ data: { organizationId: A.org.id, clientId: cl.id, caseId: c.id, title: "Êxito 30%", percent: "30" } });
  });

  it("alvará expedido entra no mês, com 95% e alerta de cobrança", async () => {
    const f = await feeForecast(A.ctx);
    expect(f.rows[0]).toMatchObject({ stage: "alvara", fee: 30000, baseSource: "valor da causa" });
    expect(f.totals.thisMonth).toBe(30000);
    expect(f.alerts).toHaveLength(1);
  });

  it("processo sigiloso não aparece para quem não está na equipe dele", async () => {
    const fin = await addMember(A.org.id, "FINANCE", "fee-fin");
    await db.case.updateMany({ where: { organizationId: A.org.id }, data: { confidential: true } });
    const f = await feeForecast(fin.ctx);
    expect(f.rows).toHaveLength(0);
    expect(f.alerts).toHaveLength(0);
  });
});
