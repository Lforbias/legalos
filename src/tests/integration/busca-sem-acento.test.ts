import { beforeAll, describe, expect, it } from "vitest";
import type { CreateCaseInput } from "@/modules/cases/schemas";
import type { ClientInput } from "@/modules/clients/schemas";
import { searchCasesIgnoringAccents, searchClientsIgnoringAccents } from "@/server/services/accent-search.service";
import { createCase } from "@/server/services/case.service";
import { createClient } from "@/server/services/client.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const client: ClientInput = {
  type: "PERSON", status: "ACTIVE", name: "João Antônio Conceição", tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "",
  notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
};
const kase: CreateCaseInput = {
  number: "", legacyNumber: "", title: "Ação de usucapião", area: "Cível", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "",
  status: "ACTIVE", phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF",
};

describe("busca do topo sem acento", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;

  beforeAll(async () => {
    A = await makeOrgWithOwner("busca-A");
    B = await makeOrgWithOwner("busca-B");
    lawyer = await addMember(A.org.id, "LAWYER", "busca-lawyer");
    await createClient(A.ctx, client);
    await createCase(A.ctx, kase);
    await createCase(A.ctx, { ...kase, title: "Ação sigilosa", confidential: true });
  });

  it("acha cliente e processo digitando sem acento", async () => {
    expect((await searchClientsIgnoringAccents(A.ctx, "antonio conceicao")).map((c) => c.name)).toEqual(["João Antônio Conceição"]);
    expect((await searchCasesIgnoringAccents(A.ctx, "usucapiao")).map((c) => c.title)).toEqual(["Ação de usucapião"]);
  });

  it("não atravessa escritórios nem o sigilo, e trata % como texto", async () => {
    expect(await searchClientsIgnoringAccents(B.ctx, "antonio")).toEqual([]);
    expect(await searchCasesIgnoringAccents(B.ctx, "usucapiao")).toEqual([]);
    expect(await searchCasesIgnoringAccents(lawyer.ctx, "sigilosa")).toEqual([]);
    expect(await searchClientsIgnoringAccents(A.ctx, "%%")).toEqual([]);
  });
});
