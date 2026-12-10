import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { caseCoverage, coverageOverview } from "@/server/services/court-linkage.service";
import { makeOrgWithOwner } from "./helpers";

describe("cobertura por processo", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let tjsp: string;
  let trt: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("coverage");
    tjsp = (await db.case.create({ data: { organizationId: A.org.id, title: "Caso SP", number: "0532100-26.2014.8.26.0271", createdById: A.ctx.userId } })).id;
    trt = (await db.case.create({ data: { organizationId: A.org.id, title: "Caso TRT", number: "1000123-45.2026.5.02.0001", createdById: A.ctx.userId } })).id;
  });

  it("sem robô ligado e sem DJEN, tudo descoberto com o motivo", async () => {
    const o = await coverageOverview(A.ctx);
    expect(o).toMatchObject({ total: 2, covered: 0, djenMonitors: 0 });
    const c = await caseCoverage(A.ctx, trt);
    expect(c?.covered).toBe(false);
    expect(c?.reason).toMatch(/TRT2 não está ligado/);
  });

  it("robô atualizado cobre o processo; DJEN rodando cobre todos", async () => {
    await db.courtSync.create({ data: { organizationId: A.org.id, caseId: tjsp, source: "eproc", externalSyncId: "s1", contractVersion: "1", status: "complete", eventsCoverage: "complete", documentsCoverage: "complete", counts: {}, processMetadata: {}, documentManifest: [], startedAt: new Date(), retrievedAt: new Date() } });
    expect((await caseCoverage(A.ctx, tjsp))?.sources.find((s) => s.key === "tribunal")).toMatchObject({ ok: true });
    await db.djenMonitor.create({ data: { organizationId: A.org.id, label: "OAB", oabNumber: "123456", oabUf: "SP", lastSuccessAt: new Date(), createdById: A.ctx.userId } as never });
    const o = await coverageOverview(A.ctx);
    expect(o.covered).toBe(2);
    expect(o.djenHealthy).toBe(true);
    const c = await caseCoverage(A.ctx, trt);
    expect(c?.sources.find((s) => s.key === "diario")?.ok).toBe(true);
  });
});
