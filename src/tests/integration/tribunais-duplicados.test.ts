import { createHash } from "node:crypto";
import type { Page } from "playwright-core";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_EPROC_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import { KzApiError, type KzClient } from "@/lib/robots/pje/kz-api";
import { PJE_TARGETS } from "@/lib/robots/pje/targets";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/security/totp";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { syncPjeKzAcervo } from "@/server/robots/pje-kz-sync";
import { claimNextJob, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { createCase, archiveCase } from "@/server/services/case.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { ingestCourtDocument } from "@/server/services/court-document-ingest.service";
import { ingestCourtSync } from "@/server/services/court-sync-ingest.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { connectEprocPortal } from "@/server/services/portal-access.service";
import { POST as matchProcesses } from "@/app/api/court-sync/match-processes/route";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/session", () => ({ getTenant: async () => ({ ctx: session.ctx }) }));
vi.mock("@/server/http", async (original) => ({ ...(await original<typeof import("@/server/http")>()), isSameOrigin: () => true }));

const cnj = (seq: string, segment = "8", court = "26", origin = "0100") => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment, court, origin })}.2025.${segment}.${court}.${origin}`;
const newCase = (number: string) => ({ number, legacyNumber: "", title: "Processo", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const });

describe("tribunais não duplicam", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  const rowsOf = (number: string) => db.case.findMany({ where: { organizationId: a.org.id, number }, select: { id: true, deletedAt: true } });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    process.env.COURT_SYNC_INGEST_ENABLED = "1";
    a = await makeOrgWithOwner("duplicados");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    session.ctx = a.ctx;
  });

  it("acervo PJe: excluído não volta, arquivado não dobra, rodadas juntas criam um só", async () => {
    const [gone, archived, fresh] = [cnj("1000001", "5", "15"), cnj("1000002", "5", "15"), cnj("1000003", "5", "15")];
    await archiveCase(a.ctx, (await createCase(a.ctx, newCase(gone))).id);
    const kept = (await createCase(a.ctx, newCase(archived))).id;
    await db.case.update({ where: { id: kept }, data: { archivedAt: new Date() } });
    const painel = [gone, archived, fresh].map((numeroProcesso, i) => ({ id: i + 1, numeroProcesso }));
    const client = { json: async (path: string) => {
      const tipo = new URL(path, "http://x").searchParams.get("tipoPainelAdvogado");
      if (tipo === "1") return { resultado: painel, totalRegistros: painel.length };
      if (tipo) return { resultado: [], totalRegistros: 0 };
      throw new KzApiError("O PJe respondeu HTTP 500.", 500);
    } } as unknown as KzClient;
    const target = PJE_TARGETS.find((t) => t.key === "trt15-1g")!;
    const run = () => syncPjeKzAcervo({ http: { client, painelUserId: 1 }, mode: "check", target, access: { id: "00000000-0000-4000-8000-000000000001", organizationId: a.org.id, userId: a.ctx.userId, target: target.key }, ctx: a.ctx, jobId: "j", onProgress: async () => undefined });
    await Promise.all([run(), run()]);
    await run();
    expect((await rowsOf(gone)).map((c) => Boolean(c.deletedAt))).toEqual([true]);
    expect((await rowsOf(archived)).map((c) => c.id)).toEqual([kept]);
    expect(await rowsOf(fresh)).toHaveLength(1);
    expect(await db.caseEvent.count({ where: { organizationId: a.org.id, externalKey: `pje-portfolio:trt15-1g:${fresh}` } })).toBe(1);
  });

  it("acervo eproc: 1º e 2º grau usam o mesmo cadastro e o excluído não volta", async () => {
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "dd11" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    const [gone, shared] = [cnj("2000001"), cnj("2000002")];
    await archiveCase(a.ctx, (await createCase(a.ctx, newCase(gone))).id);
    const deps: RobotDeps = {
      openPage: async () => ({ page: {} as Page, close: async () => undefined }),
      loginEproc: async () => ({ ok: true, signature: { host: "eproc1g.tjsp.jus.br", path: "/", title: "eproc", headings: [], fields: [], buttons: [] } }),
      discoverPortfolio: async () => ({ numbers: [gone, shared], pagesRead: 1, complete: true, message: null }),
      readEprocNotices: async () => ({ rows: [], truncated: false, recognized: true }),
    };
    for (const targetKey of ["tjsp-1g", "tjsp-2g"]) {
      const accessId = (await connectEprocPortal(a.ctx, { targetKey, certificateId, otp: generateTotpSecret() })).id;
      await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
      await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_PORTFOLIO", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, scheduled: true } } });
      const job = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
      await runJob(job.id, deps);
      await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
      // o agendador é global: não deixa acesso ligado para os testes de outros arquivos
      await db.portalAccess.update({ where: { id: accessId }, data: { enabled: false } });
    }
    expect((await rowsOf(gone)).map((c) => Boolean(c.deletedAt))).toEqual([true]);
    expect(await rowsOf(shared)).toHaveLength(1);
  });

  it("conector (match-processes) não recadastra o excluído", async () => {
    const gone = cnj("3000001");
    await archiveCase(a.ctx, (await createCase(a.ctx, newCase(gone))).id);
    const res = await matchProcesses(new NextRequest("http://localhost/api/court-sync/match-processes", { method: "POST", body: JSON.stringify({ processNumbers: [gone.replace(/\D/g, "")], createMissing: true }) }));
    expect(await res.json()).toMatchObject({ created: [], excluded: [gone] });
    expect(await rowsOf(gone)).toHaveLength(1);
  });

  it("a mesma coleta repetida ou simultânea não duplica andamento nem documento", async () => {
    const number = cnj("4000001");
    const caseId = (await createCase(a.ctx, newCase(number))).id;
    const bytes = Buffer.from("%PDF-1.4\nteste\n%%EOF");
    const at = "2026-02-01T12:00:00.000Z";
    const contract = (syncId: string) => ({
      contractVersion: "1.0",
      sync: { syncId, status: "complete", startedAt: at, completedAt: at, cursor: null, coverage: { events: "complete", documents: "complete" }, counts: { events: 1, documents: 1, downloaded: 1, pending: 0, failed: 0 } },
      process: { processNumber: number, court: { tribunal: "TJSP", system: "EPROC", degree: "1º grau" }, class: null, competence: null, status: null, courtUnit: null, filedAt: null, retrievedAt: at },
      events: [{ externalId: "1", occurredAt: at, title: "Petição inicial", description: null, documentIds: ["d1"] }],
      documents: [{ externalId: "d1", eventExternalId: "1", label: "INIC1", fileName: "1_INIC1.pdf", mediaType: "application/pdf", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), retrievalStatus: "downloaded", error: null }],
    });
    const [r1, r2] = await Promise.all([ingestCourtSync(a.ctx, caseId, contract("s1")), ingestCourtSync(a.ctx, caseId, contract("s2"))]);
    expect(r1.insertedEvents + r2.insertedEvents).toBe(1);
    await Promise.allSettled([ingestCourtDocument(a.ctx, r1.id, "d1", bytes), ingestCourtDocument(a.ctx, r2.id, "d1", bytes)]);
    await ingestCourtDocument(a.ctx, r2.id, "d1", bytes);
    expect(await db.caseEvent.count({ where: { caseId, kind: "COURT_MOVEMENT" } })).toBe(1);
    expect(await db.document.count({ where: { caseId } })).toBe(1);
    expect(await db.caseEventDocument.count({ where: { caseId } })).toBe(1);
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });
});
