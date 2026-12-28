import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { recommendedPjeTargets } from "@/server/services/court-linkage.service";
import { makeOrgWithOwner } from "./helpers";

describe("PJe recomendados pelos processos do escritório", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  beforeAll(async () => {
    A = await makeOrgWithOwner("pje-rec");
    for (const [i, n] of ["1000123-45.2026.5.02.0001", "1000124-45.2026.5.02.0001", "0010000-11.2025.5.15.0001", "0532100-26.2014.8.26.0271"].entries()) {
      await db.case.create({ data: { organizationId: A.org.id, title: `Caso ${i}`, number: n, createdById: A.ctx.userId } });
    }
  });
  it("lista TRT2 e TRT15 (1º e 2º grau), com a contagem, e some depois de ligado", async () => {
    const r = await recommendedPjeTargets(A.ctx);
    const keys = r.map((x) => x.key);
    expect(keys).toEqual(expect.arrayContaining(["trt2-1g", "trt2-2g", "trt15-1g"]));
    expect(r.find((x) => x.key === "trt2-1g")?.cases).toBe(2);
    expect(keys.some((k) => k.startsWith("tjsp"))).toBe(false);
    await db.portalAccess.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, system: "pje", target: "trt2-1g", label: "TRT2", authMethod: "CERTIFICATE", secretEnc: "x" } });
    expect((await recommendedPjeTargets(A.ctx)).map((x) => x.key)).not.toContain("trt2-1g");
  });
});
