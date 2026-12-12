import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { createCase, listCaseEvents } from "@/server/services/case.service";
import { cleanTags, instancesForEvents, lastCourtMovements, setCaseEventTags, setCourtMonitoring } from "@/server/services/case-monitoring.service";
import { makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "TJSP", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

describe("Processo: vinculado ao tribunal, última movimentação, instâncias e etiquetas", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId = "";
  beforeAll(async () => {
    A = await makeOrgWithOwner("mon-A");
    B = await makeOrgWithOwner("mon-B");
    caseId = (await createCase(A.ctx, caseBase)).id;
  });

  it("começa vinculado; desvincular e vincular registram na linha do tempo; outro escritório não mexe", async () => {
    expect((await db.case.findUniqueOrThrow({ where: { id: caseId } })).courtMonitoring).toBe(true);
    await setCourtMonitoring(A.ctx, caseId, false);
    await setCourtMonitoring(A.ctx, caseId, false); // repetido não duplica registro
    expect((await db.case.findUniqueOrThrow({ where: { id: caseId } })).courtMonitoring).toBe(false);
    const titles = (await listCaseEvents(A.ctx, caseId)).map((e) => e.title);
    expect(titles.filter((t) => t.startsWith("Processo desvinculado"))).toHaveLength(1);
    await expect(setCourtMonitoring(B.ctx, caseId, true)).rejects.toThrow();
    await setCourtMonitoring(A.ctx, caseId, true);
    expect((await db.case.findUniqueOrThrow({ where: { id: caseId } })).courtMonitoring).toBe(true);
  });

  it("última movimentação considera só andamentos do tribunal", async () => {
    await db.caseEvent.createMany({ data: [
      { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Conclusos", occurredAt: new Date("2026-11-20T10:00:00Z"), externalKey: "pje-portfolio:trt2-2g:1" },
      { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Sentença", occurredAt: new Date("2026-11-25T10:00:00Z"), externalKey: "court:TJSP:99" },
      { organizationId: A.org.id, caseId, source: "INTERNAL", kind: "NOTE", title: "Nota", occurredAt: new Date("2026-12-01T10:00:00Z") },
    ] });
    const last = await lastCourtMovements(A.ctx, [caseId]);
    expect(last.get(caseId)?.toISOString()).toBe("2026-11-25T10:00:00.000Z");
    expect((await lastCourtMovements(B.ctx, [caseId])).size).toBe(0);
  });

  it("agrupa por instância pelo acesso ou pelo grau gravado na sincronização", async () => {
    const now = new Date();
    await db.courtSync.create({ data: { organizationId: A.org.id, caseId, source: "TJSP", externalSyncId: "s1", contractVersion: "1", status: "COMPLETE", eventsCoverage: "complete", documentsCoverage: "complete", counts: {}, processMetadata: { court: { tribunal: "TJSP", system: "EPROC", degree: "1º grau" } }, documentManifest: [], startedAt: now, retrievedAt: now } });
    const events = await listCaseEvents(A.ctx, caseId);
    const inst = await instancesForEvents(A.ctx, caseId, events);
    const by = (title: string) => inst.get(events.find((e) => e.title === title)!.id);
    expect(by("Conclusos")).toBe("2ª instância");
    expect(by("Nota")).toBe("Registros do escritório");
    expect(by("Sentença")).toBe("1ª instância");
  });

  it("etiquetas: limpa, sem repetir, até 8; isoladas por escritório", async () => {
    expect(cleanTags(["  Urgente ", "urgente", "Cliente   avisado"])).toEqual(["Urgente", "Cliente avisado"]);
    expect(() => cleanTags(Array.from({ length: 9 }, (_, i) => `t${i}`))).toThrow(/8 etiquetas/);
    const ev = (await listCaseEvents(A.ctx, caseId)).find((e) => e.title === "Sentença")!;
    expect(await setCaseEventTags(A.ctx, caseId, ev.id, ["Recorrer"])).toEqual(["Recorrer"]);
    expect((await listCaseEvents(A.ctx, caseId)).find((e) => e.id === ev.id)?.tags).toEqual(["Recorrer"]);
    await expect(setCaseEventTags(B.ctx, caseId, ev.id, ["x"])).rejects.toThrow();
  });
});
