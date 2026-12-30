import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_EPROC_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob, enqueueDuePjeSyncs, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { connectEprocPortal } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { countCentralNotices, listPublicDjenNotices } from "@/server/services/public-judicial.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const SIG = { host: "eproc1g.tjsp.jus.br", path: "/eproc/controlador.php", title: "Painel", headings: [], fields: [], buttons: [] };
const cnj = (seq: string) => `${seq}-${computeCnjCheck({ sequence: seq, year: "2025", segment: "8", court: "26", origin: "0100" })}.2025.8.26.0100`;

describe("eproc no ciclo automático e na Central Judicial", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accessId: string;
  const deps = (rows: { processNumber: string; event: string | null; eventDate: string | null; deadline: string | null }[] | null): RobotDeps => ({
    openPage: async () => ({ page: {} as Page, close: async () => undefined }),
    loginEproc: async () => ({ ok: true, signature: SIG }),
    discoverPortfolio: async () => ({ numbers: [], pagesRead: 1, complete: true, message: null }),
    readEprocNotices: async () => (rows ? { rows, truncated: false, recognized: true } : null),
  });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("eproc-auto");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "ee01" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    accessId = (await connectEprocPortal(a.ctx, { targetKey: "tjsp-1g", certificateId, otp: generateTotpSecret() })).id;
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  it("agendador: só agenda eproc que já importou o acervo uma vez e venceu o intervalo", async () => {
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", lastSyncAt: null } });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    expect(await db.robotJob.count({ where: { accessId } })).toBe(0);
    await db.portalAccess.update({ where: { id: accessId }, data: { lastSyncAt: new Date(Date.now() - 2 * 3_600_000) } });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    const job = await db.robotJob.findFirstOrThrow({ where: { accessId } });
    expect(job).toMatchObject({ kind: "SYNC_PORTFOLIO", status: "QUEUED" });
    expect(job.summary).toMatchObject({ scheduled: true });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    expect(await db.robotJob.count({ where: { accessId } })).toBe(1);
  });

  it("a atualização lê a lista de citações/intimações e manda para a Central, sem duplicar", async () => {
    const rows = [
      { processNumber: cnj("1000001"), event: "Intimação Eletrônica - Expedida/Certificada", eventDate: "03/12/2026 10:15", deadline: "15/12/2026" },
      { processNumber: cnj("1000002"), event: "Citação Eletrônica", eventDate: "04/12/2026 09:00", deadline: null },
    ];
    const c = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    expect(await runJob(c.id, deps(rows))).toEqual({ status: "DONE" });
    const { items } = await listPublicDjenNotices(a.ctx, 100, { source: "tribunais" });
    expect(items).toHaveLength(2);
    const first = items.find((i) => i.caseNumber === cnj("1000001"))!;
    expect(first).toMatchObject({ sourceSystem: "eproc", courtCode: "TJSP", kind: "INTIMACAO" });
    expect(first.content).toMatch(/Prazo: 15\/12\/2026/);
    expect(first.content).toMatch(/não abriu a intimação/);
    expect(first.publishedAt?.toISOString().slice(0, 10)).toBe("2026-12-03");
    expect((await countCentralNotices(a.ctx)).tribunais).toBe(2);
    const summary = JSON.stringify((await db.robotJob.findUniqueOrThrow({ where: { id: c.id } })).summary);
    expect(summary).toMatch(/2 nova\(s\) em Publicações/);

    // segunda rodada: mesma lista, nada novo
    const again = await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_PORTFOLIO", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN } } });
    const c2 = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    expect(c2.id).toBe(again.id);
    await runJob(c2.id, deps(rows));
    expect((await countCentralNotices(a.ctx)).tribunais).toBe(2);
    expect(JSON.stringify((await db.robotJob.findUniqueOrThrow({ where: { id: c2.id } })).summary)).toMatch(/0 nova\(s\)/);
  });

  it("lista não encontrada: avisa e não registra nada", async () => {
    const before = (await countCentralNotices(a.ctx)).tribunais;
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId, kind: "SYNC_PORTFOLIO", summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN } } });
    const c = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    // lista não lida é rodada parcial, não sucesso
    expect(await runJob(c.id, deps(null))).toEqual({ status: "FAILED" });
    expect((await countCentralNotices(a.ctx)).tribunais).toBe(before);
    expect(JSON.stringify((await db.robotJob.findUniqueOrThrow({ where: { id: c.id } })).summary)).toMatch(/não encontrada no painel/);
  });
});

describe("retomada automática dos anexos pendentes do eproc", () => {
  it("volta só nos processos com anexo por baixar, sem adiar o lote do dia", async () => {
    const o = await makeOrgWithOwner("eproc-retoma");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    process.env.EVOLUTION_PJE_LOGIN_ORGS = o.org.id;
    const access = await db.portalAccess.create({ data: { organizationId: o.org.id, userId: o.owner.id, system: "eproc-portal", target: "tjsp-1g", label: "x", authMethod: "CERTIFICATE", secretEnc: "x", status: "CONNECTED", lastSyncAt: new Date() } });
    const make = async (seq: string, documents: Record<string, unknown>) => {
      const c = await db.case.create({ data: { organizationId: o.org.id, title: `Processo ${seq}`, number: cnj(seq), court: "TJSP", courtSystem: "eproc" } });
      await db.$executeRaw`INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at)
        VALUES (${o.org.id}::uuid, ${c.id}::uuid, 'tjsp-1g', ${JSON.stringify({ documents })}::jsonb, now())`;
      return c.id;
    };
    const pending = await make("2000001", { a: { status: "pending", attempts: 0 } });
    await make("2000002", { a: { status: "saved" }, b: { status: "pending", unlisted: true }, c: { status: "failed", attempts: 3 } });
    const batches = async () => (await db.robotJob.findMany({ where: { accessId: access.id, kind: "SYNC_CASE" }, orderBy: { createdAt: "asc" } })).map((j) => j.summary as { caseIds: string[]; backfill?: boolean });
    const finish = () => db.robotJob.updateMany({ where: { accessId: access.id }, data: { status: "DONE" } });
    const later = (min: number) => new Date(Date.now() + min * 60_000);

    await enqueueDuePjeSyncs(new Date(), { force: true });
    expect((await batches()).map((b) => b.caseIds.length)).toEqual([2]);
    await finish();
    await enqueueDuePjeSyncs(later(30), { force: true });
    expect(await batches()).toHaveLength(1);
    await finish();
    await enqueueDuePjeSyncs(later(150), { force: true });
    expect((await batches())[1]).toMatchObject({ backfill: true, caseIds: [pending] });
    await finish();
    // o lote do dia continua valendo 24 h depois do anterior, mesmo com rodadas extras no meio
    await enqueueDuePjeSyncs(later(25 * 60), { force: true });
    const all = await batches();
    expect(all).toHaveLength(3);
    expect(all[2]!.backfill).toBeUndefined();
    expect(all[2]!.caseIds).toHaveLength(2);
    await db.robotJob.deleteMany({ where: { organizationId: o.org.id } });
  });
});
