import { beforeAll, describe, expect, it } from "vitest";
import { KzApiError, type KzClient } from "@/lib/robots/pje/kz-api";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { db } from "@/lib/db/client";
import { syncPjeKzAcervo } from "@/server/robots/pje-kz-sync";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { ingestCourtSync } from "@/server/services/court-sync-ingest.service";
import { createCase } from "@/server/services/case.service";
import { makeOrgWithOwner } from "./helpers";

const CNJ = "0011883-97.2023.5.15.0032";
const contract = (degree: string, title: string, at: string, syncId: string) => ({
  contractVersion: "1.0",
  sync: { syncId, status: "complete", startedAt: at, completedAt: at, cursor: null, coverage: { events: "complete", documents: "complete" }, counts: { events: 1, documents: 0, downloaded: 0, pending: 0, failed: 0 } },
  process: { processNumber: CNJ, court: { tribunal: "TJSP", system: "EPROC", degree }, class: null, competence: null, status: null, courtUnit: null, filedAt: null, retrievedAt: at },
  events: [{ externalId: "5", occurredAt: at, title, description: null, documentIds: [] }],
  documents: [],
});

describe("coleta PJe/eproc confiável", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let caseId: string;
  beforeAll(async () => {
    A = await makeOrgWithOwner("coleta");
    caseId = (await createCase(A.ctx, { number: CNJ, legacyNumber: "", title: "Processo", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE", phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" })).id;
  });
  const events = () => db.caseEvent.findMany({ where: { caseId, kind: "COURT_MOVEMENT" }, orderBy: { externalKey: "asc" }, select: { externalKey: true, title: true } });

  it("o evento 5 do 2º grau não sobrescreve o do 1º; o antigo do 2º grau muda de chave sem duplicar", async () => {
    // como era gravado antes: 2º grau na chave sem sufixo
    await ingestCourtSync(A.ctx, caseId, contract("2º grau", "Apelação", "2026-02-01T12:00:00.000Z", "s0"), { degree: "1g" });
    const again = await ingestCourtSync(A.ctx, caseId, contract("2º grau", "Apelação", "2026-02-01T12:00:00.000Z", "s1"));
    expect(again.insertedEvents).toBe(0);
    const first = await ingestCourtSync(A.ctx, caseId, contract("1º grau", "Sentença", "2025-02-01T12:00:00.000Z", "s2"));
    expect(first.insertedEvents).toBe(1);
    expect(await events()).toEqual([{ externalKey: "court:TJSP:EPROC-2g:5", title: "Apelação" }, { externalKey: "court:TJSP:EPROC:5", title: "Sentença" }]);
  });

  const target = PJE_TARGETS.find((t) => t.key === "trt15-1g")!;
  const run = (client: KzClient) => syncPjeKzAcervo({ http: { client, painelUserId: 1 }, mode: "check", target, access: { id: "00000000-0000-4000-8000-000000000001", organizationId: A.org.id, userId: A.ctx.userId, target: target.key }, ctx: A.ctx, jobId: "j", onProgress: async () => undefined });
  const expediente = { id: 9, numeroProcesso: CNJ, idProcessoParteExpediente: 77, dataCriacaoExpediente: "2026-12-01T10:00:00" };
  const fake = (painel: (tipo: string) => unknown): KzClient => ({ json: async (path: string) => painel(new URL(path, "http://x").searchParams.get("tipoPainelAdvogado")!) }) as unknown as KzClient;

  it("acervo com erro não impede a intimação e sai como falha", async () => {
    const r = await run(fake((tipo) => { if (tipo === "2") return { resultado: [expediente], totalRegistros: 1 }; throw new KzApiError("O PJe respondeu HTTP 500.", 500); }));
    expect(r).toMatchObject({ status: "failed", noticesComplete: true, newNotices: 1 });
    expect(r.message).not.toContain("Tudo em dia");
  });

  it("falha nas intimações é parcial e não conta a lista como lida", async () => {
    const r = await run(fake((tipo) => { if (tipo === "2") throw new KzApiError("O PJe respondeu HTTP 500.", 500); return { resultado: [], totalRegistros: 0 }; }));
    expect(r).toMatchObject({ status: "partial", noticesComplete: false });
  });

  it("intimação capturada antes da ciência recebe o prazo depois; expedientes iguais não viram duplicata", async () => {
    const base = { origin: "PRIVATE_COMMUNICATION" as const, sourceSystem: "pje", courtCode: "TRT15", cnj: CNJ, kind: "INTIMACAO" as const, title: "Intimação no PJe", publishedOn: "2026-12-01", orgao: null, classe: null, link: null, cancelled: false, rawHash: "h" };
    const opts = { receivedOn: "2026-12-02", header: "" };
    const a = await ingestCommunication(A.ctx, { ...base, officialId: "trt15-1g:1", content: "Ciência ainda não registrada no PJe." }, opts);
    const b = await ingestCommunication(A.ctx, { ...base, officialId: "trt15-1g:2", content: "Ciência ainda não registrada no PJe." }, opts);
    expect(b).toMatchObject({ outcome: "CREATED", duplicateContent: false });
    await ingestCommunication(A.ctx, { ...base, officialId: "trt15-1g:1", content: "Ciência registrada em 05/12/2026, 14:30.\nPrazo até 15/12/2026, 23:59." }, opts);
    expect((await db.courtNotice.findUniqueOrThrow({ where: { id: a.noticeId! } })).content).toContain("Prazo até 15/12/2026");
  });
});
