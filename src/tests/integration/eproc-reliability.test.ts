import type { Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_EPROC_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import { eprocCertificateRetry } from "@/lib/robots/pje/outcome";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob, enqueueDuePjeSyncs, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { connectEprocPortal } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const SIG = { host: "eproc1g.tjsp.jus.br", path: "/eproc/externo_controlador.php", title: "eproc", headings: [], fields: [], buttons: [] };
const cnj = (seq: string, origin = "0100") => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin })}.2025.8.26.${origin}`;
const MIN = 60_000;

describe("eproc TJSP: robô não para por tropeço do tribunal nem por reinício", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accessId: string;
  const certRejected: RobotDeps["loginEproc"] = async () => ({ ok: false, code: "CERTIFICATE_REJECTED", message: "O eproc informou que não foi possível validar o certificado digital.", retryable: false, signature: SIG });
  const deps = (over: Partial<RobotDeps> = {}): RobotDeps => ({
    openPage: async () => ({ page: {} as Page, close: async () => undefined }),
    loginEproc: async () => ({ ok: true, signature: SIG }),
    discoverPortfolio: async () => ({ numbers: [], pagesRead: 1, complete: true, message: null }),
    readEprocNotices: async () => ({ rows: [], truncated: false, recognized: true }),
    ...over,
  });
  const runNext = async (d: RobotDeps, at = new Date()) => {
    const c = (await claimNextJob(at, { organizationId: a.org.id }))!;
    expect(c).toBeTruthy();
    return { id: c.id, out: await runJob(c.id, d) };
  };

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("eproc-reliab");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "ee77" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    accessId = (await connectEprocPortal(a.ctx, { targetKey: "tjsp-1g", certificateId, otp: generateTotpSecret() })).id;
  });

  beforeEach(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    // o agendador é global: um acesso ligado e com processos daqui criaria trabalhos nos testes de outros arquivos
    await db.portalAccess.update({ where: { id: accessId }, data: { enabled: false } });
  });

  it("regra pura: só repete se o acesso entrou há pouco; 15, 30, 60, 120 min e depois para", () => {
    const now = new Date("2026-12-11T03:00:00Z");
    const recent = new Date(now.getTime() - 60 * MIN);
    expect([1, 2, 3, 4].map((attempts) => eprocCertificateRetry({ attempts, lastLoginAt: recent, now })?.retryInMs)).toEqual([15 * MIN, 30 * MIN, 60 * MIN, 120 * MIN]);
    expect(eprocCertificateRetry({ attempts: 5, lastLoginAt: recent, now })).toBeNull();
    expect(eprocCertificateRetry({ attempts: 1, lastLoginAt: null, now })).toBeNull();
    expect(eprocCertificateRetry({ attempts: 1, lastLoginAt: new Date(now.getTime() - 4 * 86_400_000), now })).toBeNull();
  });

  it("certificado recusado logo depois de um login bom: continua conectado e tenta de novo sozinho", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: new Date(Date.now() - 60 * MIN), lastSyncAt: new Date(Date.now() - 60 * MIN) } });
    const job = await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_PORTFOLIO", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, scheduled: true } } });
    const t0 = Date.now();
    const { out } = await runNext(deps({ loginEproc: certRejected }));
    expect(out.status).toBe("QUEUED");
    const after = await db.robotJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("QUEUED");
    expect(after.runAfter.getTime() - t0).toBeGreaterThanOrEqual(14 * MIN);
    expect(after.message).toMatch(/instabilidade do tribunal; nova tentativa automática em 15 min/);
    const acc = await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } });
    expect(acc.status).toBe("CONNECTED");

    // na 2ª tentativa o tribunal volta ao normal: tudo segue
    const { out: out2 } = await runNext(deps(), new Date(Date.now() + 16 * MIN));
    expect(out2.status).toBe("DONE");
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } })).status).toBe("CONNECTED");
  });

  it("recusa que persiste por ~4 h: aí sim pede alguém, dizendo quantas vezes tentou", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: new Date(Date.now() - 30 * MIN) } });
    const job = await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_PORTFOLIO", attempts: 4, summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, scheduled: true } } });
    const { out } = await runNext(deps({ loginEproc: certRejected }));
    expect(out.status).toBe("WAITING_PERSON");
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: job.id } })).message).toMatch(/tentou 5 vezes/);
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } })).status).toBe("NEEDS_ACTION");
  });

  it("certificado recusado sem login bom recente: pede alguém na hora (não insiste)", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: null } });
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN } } });
    const { out } = await runNext(deps({ loginEproc: certRejected }));
    expect(out.status).toBe("WAITING_PERSON");
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } })).status).toBe("NEEDS_ACTION");
  });

  it("lote automático começa pelos processos do acervo do eproc; quem falhou no último lote vai para o fim", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: new Date(), lastSyncAt: new Date() } });
    const mk = (title: string, number: string) => db.case.create({ data: { organizationId: a.org.id, title, number, createdById: a.ctx.userId } });
    // os "só monitorados" são mais recentes: na ordem antiga eles vinham antes do acervo
    const inEproc = await mk("No acervo", cnj("4001001"));
    await db.caseEvent.create({ data: { organizationId: a.org.id, caseId: inEproc.id, source: "INTERNAL", kind: "NOTE", title: "Processo localizado no acervo TJSP/eproc", externalKey: `eproc-portfolio:tjsp-1g:${inEproc.number}` } });
    const missed = await mk("Falhou antes", cnj("1001002"));
    const fresh = await mk("Monitorado", cnj("1001003"));
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_CASE", status: "FAILED", createdAt: new Date(Date.now() - 2 * 86_400_000), summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, batch: true, caseIds: [missed.id], batchResults: { [missed.id]: { ok: false, message: "Falha ao aguardar o resultado do processo.", at: new Date().toISOString() } } } } });

    await enqueueDuePjeSyncs(new Date(), { force: true });
    const batch = await db.robotJob.findFirstOrThrow({ where: { accessId, kind: "SYNC_CASE", status: "QUEUED" } });
    const ids = (batch.summary as { caseIds: string[] }).caseIds;
    expect(ids[0]).toBe(inEproc.id);
    expect(ids.indexOf(fresh.id)).toBeLessThan(ids.indexOf(missed.id));
    expect(ids.at(-1)).toBe(missed.id);
  });

  it("navegador caindo sem desligamento conta como falha: o processo não se repete sem fim e o lote não vira interrupção", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: new Date(), failureCount: 0, nextAttemptAt: null } });
    const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Derruba", number: cnj("4003001"), createdById: a.ctx.userId } });
    const job = await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_CASE", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, batch: true, caseIds: [kase.id], requestedBy: a.ctx.userId } } });
    await runNext(deps({ syncCase: async () => { throw new Error("Target page, context or browser has been closed"); } }));
    const after = await db.robotJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.attempts).toBe(1);
    expect((after.summary as { batchDone?: string[] }).batchDone).toContain(kase.id);
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } })).failureCount).toBe(1);
  });

  it("robô reiniciando no meio do lote: o lote volta para a fila sem gastar tentativa e mantém o ponto", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastLoginAt: new Date() } });
    const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Lote", number: cnj("4002001"), createdById: a.ctx.userId } });
    const job = await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_CASE", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, batch: true, scheduled: true, caseIds: [kase.id], batchDone: [], requestedBy: a.ctx.userId } } });
    const { out } = await runNext(deps({ shouldStop: () => true }));
    expect(out.status).toBe("QUEUED");
    const after = await db.robotJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("QUEUED");
    expect(after.attempts).toBe(0);
    expect(after.message).toMatch(/pausado/);
    expect((after.summary as { batchDone?: string[] }).batchDone ?? []).not.toContain(kase.id);
  });
});
