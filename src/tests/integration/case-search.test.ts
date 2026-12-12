import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { searchCaseOptions } from "@/server/services/case.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("busca de processos no seletor (lançamento do financeiro)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let luiz: string;
  let other: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    A = await makeOrgWithOwner("case-search-a");
    B = await makeOrgWithOwner("case-search-b");
    ana = await addMember(A.org.id, "LAWYER", "case-search-ana");
    luiz = (await db.client.create({ data: { organizationId: A.org.id, name: "LUIZ BERNARDES", type: "PERSON" } })).id;
    other = (await db.client.create({ data: { organizationId: A.org.id, name: "OUTRA PESSOA", type: "PERSON" } })).id;
    const mk = async (k: string, title: string, number: string | null, clientId: string | null, confidential = false) => {
      const c = await db.case.create({ data: { organizationId: A.org.id, title, number, confidential } });
      if (clientId) await db.caseParty.create({ data: { organizationId: A.org.id, caseId: c.id, clientId, role: "PLAINTIFF", name: "Parte", isOurClient: true } });
      ids[k] = c.id;
    };
    await mk("rev", "Revisional Luiz", "0001234-56.2024.8.26.0100", luiz);
    await mk("cob", "Cobrança Luiz", "5005555-11.2025.4.03.6100", luiz);
    await mk("sig", "Sigiloso Luiz", "0009999-00.2023.8.26.0001", luiz, true);
    await mk("out", "Inventário Outra", "0007777-77.2022.8.26.0001", other);
    await db.case.create({ data: { organizationId: B.org.id, title: "Revisional de outro escritório" } });
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("com cliente, lista só os processos em que ele é parte", async () => {
    const r = (await searchCaseOptions(A.ctx, { clientId: luiz })).map((c) => c.id);
    expect(r).toEqual(expect.arrayContaining([ids.rev, ids.cob, ids.sig]));
    expect(r).not.toContain(ids.out);
  });

  it("busca pelo título ou pelo número, com ou sem pontuação", async () => {
    expect((await searchCaseOptions(A.ctx, { clientId: luiz, q: "cobran" })).map((c) => c.id)).toEqual([ids.cob]);
    expect((await searchCaseOptions(A.ctx, { q: "00012345620248260100" })).map((c) => c.id)).toEqual([ids.rev]);
    expect((await searchCaseOptions(A.ctx, { q: "5005555-11" })).map((c) => c.id)).toEqual([ids.cob]);
    expect((await searchCaseOptions(A.ctx, { clientId: luiz, q: "Inventário" }))).toEqual([]);
  });

  it("respeita o sigilo e o escritório", async () => {
    expect((await searchCaseOptions(ana.ctx, { clientId: luiz })).map((c) => c.id)).not.toContain(ids.sig);
    expect(await searchCaseOptions(B.ctx, { clientId: luiz })).toEqual([]);
    expect((await searchCaseOptions(B.ctx, { q: "Revisional" })).every((c) => !Object.values(ids).includes(c.id))).toBe(true);
  });
});
