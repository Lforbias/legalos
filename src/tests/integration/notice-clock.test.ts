import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { clockWatch, noticeClock } from "@/server/services/notice-clock.service";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "1000999-43.2026.5.02.0001";
const base = { cnj: CNJ, kind: "INTIMACAO" as const, orgao: null, classe: null, link: null, cancelled: false, courtCode: "TRT2" };

describe("relógio da intimação (serviço)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let expId: string;
  let djenId: string;
  const now = new Date("2026-11-09T15:00:00Z");
  beforeAll(async () => {
    A = await makeOrgWithOwner("clock");
    await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Banco", number: CNJ, createdById: A.ctx.userId } });
    expId = (await ingestCommunication(A.ctx, { ...base, origin: "PRIVATE_COMMUNICATION", sourceSystem: "pje", officialId: "trt2-1g:1", title: "Intimação no PJe TRT2", content: "Expedida em 02/11/2026 10:00.\nCiência ainda não registrada no PJe.", publishedOn: "2026-11-02", rawHash: "h1" }, { receivedOn: "2026-11-02", header: "" })).noticeId!;
    djenId = (await ingestCommunication(A.ctx, { ...base, origin: "DJEN_PUBLICATION", sourceSystem: "djen", officialId: "555", title: "Intimação (DJEN)", content: "Fica a parte intimada.", publishedOn: "2026-11-03", rawHash: "h2" }, { receivedOn: "2026-11-03", header: "" })).noticeId!;
  });

  it("expediente: conta a ciência tácita e acha o mesmo ato no Diário com início diferente", async () => {
    const r = (await noticeClock(A.ctx, expId, now))!;
    expect(r.clock).toMatchObject({ state: "TACITA_PENDENTE", tacitDate: "2026-11-12", daysToTacit: 3, startDate: "2026-11-13" });
    expect(r.twin?.id).toBe(djenId);
    expect(r.conflict).toBe(true);
    expect(r.safeStart).toBe("2026-11-05"); // DJEN 03/11 → publica 04/11 → prazo 05/11
  });

  it("Central: lista o que vira ciência em até 3 dias e as divergências", async () => {
    const w = await clockWatch(A.ctx, now);
    expect(w.soon.map((s) => s.id)).toContain(expId);
    expect(w.conflicts).toHaveLength(1);
    expect(w.conflicts[0]).toMatchObject({ id: expId, twinId: djenId, safe: "2026-11-05" });
  });
});
