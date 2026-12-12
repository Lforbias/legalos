import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { monitorAllClients, syncDjen } from "@/server/services/djen.service";
import { djenItem, djenPage } from "../fixtures/djen-samples";
import { makeOrgWithOwner } from "./helpers";

describe("seu cliente foi processado — DJEN SIMULADO", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("cli-new");
    await db.client.create({ data: { organizationId: A.org.id, type: "COMPANY", name: "Padaria Pão Dourado Ltda" } });
    await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Ana" } });
    await db.case.create({ data: { organizationId: A.org.id, title: "Já acompanhado", number: "1000111-74.2026.5.02.0001", createdById: A.ctx.userId } });
  });

  it("cria um monitoramento por cliente, pula nome incompleto e não duplica", async () => {
    const r = await monitorAllClients(A.ctx);
    expect(r.created).toBe(1);
    expect(r.skipped[0]).toMatchObject({ name: "Ana" });
    expect((await monitorAllClients(A.ctx)).created).toBe(0);
    const m = await db.djenMonitor.findFirstOrThrow({ where: { organizationId: A.org.id, clientId: { not: null } } });
    expect(m).toMatchObject({ kind: "NAME", searchTerm: "PADARIA PÃO DOURADO LTDA", personType: "PJ" });
  });

  it("processo desconhecido vira aviso de possível processo novo; o já acompanhado não", async () => {
    const m = await db.djenMonitor.findFirstOrThrow({ where: { organizationId: A.org.id, clientId: { not: null } } });
    const items = [
      djenItem({ id: 8801, siglaTribunal: "TRT2", numero_processo: "10009994320265020001", texto: "Reclamante x PADARIA PÃO DOURADO LTDA. Notifique-se a reclamada para audiência." }),
      djenItem({ id: 8802, siglaTribunal: "TRT2", numero_processo: "10001117420265020001", texto: "PADARIA PÃO DOURADO LTDA, manifeste-se." }),
    ];
    await syncDjen(A.ctx, m.id, { http: async () => ({ status: 200, body: djenPage(items) }), pauseMs: 0 });
    const tagged = await db.courtNotice.findMany({ where: { organizationId: A.org.id, tags: { has: "cliente: processo novo" } }, select: { caseNumber: true } });
    expect(tagged.map((t) => t.caseNumber)).toEqual(["1000999-43.2026.5.02.0001"]);
    const n = await db.notification.findFirst({ where: { organizationId: A.org.id, kind: "djen.client_new_case" } });
    expect(n?.title).toMatch(/Padaria Pão Dourado/);
  });
});
