/** Cada processo no grau em que pode existir; "não encontrado" no outro grau não conta como falha. */
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_EPROC_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob, enqueueDuePjeSyncs, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { linkageOverview } from "@/server/services/court-linkage.service";
import { eprocCaseIds } from "@/server/services/eproc-case-sync.service";
import { connectEprocPortal } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const SIG = { host: "eproc2g.tjsp.jus.br", path: "/eproc/", title: "eproc", headings: [], fields: [], buttons: [] };
const cnj = (seq: string, origin = "0100") => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin })}.2025.8.26.${origin}`;
const notFound = (degree: string, number: string) => `O TJSP · ${degree}º grau (eproc) informou que o processo ${number} não foi encontrado neste sistema (pode estar no e-SAJ, ser físico ou de outro grau).`;

describe("eproc TJSP: graus", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let first: string, second: string;
  let firstOnly: { id: string; number: string | null }, born: { id: string; number: string | null }, appealed: { id: string; number: string | null };

  const mk = (title: string, number: string, extra: Record<string, unknown> = {}) => db.case.create({ data: { organizationId: a.org.id, title, number, createdById: a.ctx.userId, ...extra } });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("eproc-graus");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "ee88" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    const otp = generateTotpSecret();
    first = (await connectEprocPortal(a.ctx, { targetKey: "tjsp-1g", certificateId, otp })).id;
    second = (await connectEprocPortal(a.ctx, { targetKey: "tjsp-2g", certificateId, otp })).id;
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    // carimbo do tribunal nos três: era o que levava processo só de 1º grau para o lote do 2º
    const stamp = { court: "TJSP", courtSystem: "esaj" };
    firstOnly = await mk("Só 1º grau", cnj("5001001"), stamp);
    born = await mk("Nasce no tribunal", cnj("5001002", "0000"), stamp);
    appealed = await mk("Com recurso", cnj("5001003"), stamp);
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId: appealed.id, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Remetidos os Autos (em grau de recurso) para o Tribunal de Justiça" } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    await db.portalAccess.updateMany({ where: { id: { in: [first, second] } }, data: { enabled: false } });
  });

  it("cada grau recebe só o que pode existir nele", async () => {
    expect([...await eprocCaseIds(a.org.id, "TJSP", "tjsp-1g", "1")].sort()).toEqual([firstOnly.id, appealed.id].sort());
    expect([...await eprocCaseIds(a.org.id, "TJSP", "tjsp-2g", "2")].sort()).toEqual([born.id, appealed.id].sort());
  });

  it("registros antigos: 'não encontrado' no grau errado não vira falha nem rodada com falha", async () => {
    await db.portalAccess.updateMany({ where: { id: { in: [first, second] } }, data: { status: "CONNECTED", lastLoginAt: new Date() } });
    const at = new Date().toISOString();
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: second, kind: "SYNC_CASE", status: "FAILED", message: `Login validado; a sincronização do processo falhou: nenhum dos 1 processo(s) pôde ser lido (${notFound("2", firstOnly.number!)})`, summary: { batch: true, batchResults: { [firstOnly.id]: { ok: false, message: notFound("2", firstOnly.number!), at } } } } });
    const row = (await linkageOverview(a.ctx)).courts.find((c) => c.court === "TJSP")!;
    expect(row).toMatchObject({ failed: 0, never: 3 });
    expect(row.diagnosis.tone).not.toBe("error");

    // no 1º grau, onde o processo deveria estar, continua sendo falha — e some quando o outro grau o traz
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: first, kind: "SYNC_CASE", status: "QUEUED", summary: { batch: true, batchResults: { [appealed.id]: { ok: false, message: notFound("1", appealed.number!), at } } } } });
    expect((await linkageOverview(a.ctx)).courts.find((c) => c.court === "TJSP")!.failed).toBe(1);
    const when = new Date(Date.now() - 3_600_000);
    await db.courtSync.create({ data: { organizationId: a.org.id, caseId: appealed.id, source: "TJSP:EPROC", externalSyncId: "g2", contractVersion: "1", status: "complete", eventsCoverage: "complete", documentsCoverage: "complete", counts: {}, processMetadata: {}, documentManifest: [], startedAt: when, retrievedAt: when } });
    expect((await linkageOverview(a.ctx)).courts.find((c) => c.court === "TJSP")!).toMatchObject({ failed: 0, synced: 1 });
  });

  it("lote do 2º grau em que o processo não está lá termina sem falha; portfólio na fila não segura o lote", async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    await db.portalAccess.update({ where: { id: second }, data: { status: "CONNECTED", lastLoginAt: new Date(), failureCount: 0, nextAttemptAt: null } });
    await db.portalAccess.update({ where: { id: first }, data: { enabled: false } });
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: second, kind: "SYNC_PORTFOLIO", status: "QUEUED", runAfter: new Date(Date.now() + 3_600_000), summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN } } });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    const batch = await db.robotJob.findFirstOrThrow({ where: { accessId: second, kind: "SYNC_CASE" } });
    expect([...(batch.summary as { caseIds: string[] }).caseIds].sort()).toEqual([born.id, appealed.id].sort());

    await db.robotJob.update({ where: { id: batch.id }, data: { summary: { ...(batch.summary as object), caseIds: [appealed.id] } } });
    const deps: RobotDeps = {
      openPage: async () => ({ page: {} as Page, close: async () => undefined }),
      loginEproc: async () => ({ ok: true, signature: SIG }),
      syncCase: async ({ caseId }) => ({ caseId, processNumber: appealed.number, status: "failed", events: 0, insertedEvents: 0, documents: 0, transferredDocuments: 0, failedDocuments: 0, pendingDocuments: 0, courtSyncId: null, message: notFound("2", appealed.number!) }),
    };
    const claimed = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    expect(claimed.id).toBe(batch.id);
    expect((await runJob(claimed.id, deps)).status).toBe("DONE");
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: batch.id } })).message).toMatch(/0 com falha, 1 que não estão neste grau/);
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: second } })).failureCount).toBe(0);
  });
});
