import type { Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_PJE_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import type { LoginOutcome } from "@/lib/robots/pje/login";
import { CertificateOpenError } from "@/lib/robots/pje/pjeoffice";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/security/totp";
import { beatRobotHeartbeat, claimNextJob, enqueueDuePjeSyncs, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { ROBOT_HEARTBEAT_JOB } from "@/server/job-runs";
import { connectPje } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const SIG = { host: "pje.trt15.jus.br", path: "/", title: "Painel", headings: [], fields: [], buttons: [] };
const fail = (code: "NETWORK" | "BAD_CREDENTIALS", retryable: boolean): LoginOutcome => ({ ok: false, code, message: `falha ${code}`, retryable, signature: SIG });

describe("robô: falhas passageiras, prazo e sinal de vida", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ids: string[];
  const deps = (outcome: LoginOutcome, over: Partial<RobotDeps> = {}): RobotDeps => ({
    openPage: async () => ({ page: { context: () => ({ addCookies: async () => undefined, storageState: async () => ({ cookies: [] }) }) } as unknown as Page, close: async () => undefined }),
    login: async () => outcome,
    ...over,
  });
  const next = async () => (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
  const access = (id: string) => db.portalAccess.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("robo-constancia");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "cc77" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    const otp = generateTotpSecret();
    ids = [(await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId, otp }, "evolution")).ids[0]!, (await connectPje(a.ctx, { targets: ["trt2-1g"], certificateId, otp }, "evolution")).ids[0]!];
  });

  beforeEach(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    await db.portalAccess.updateMany({ where: { organizationId: a.org.id }, data: { status: "CONNECTED", enabled: true, failureCount: 0, nextAttemptAt: null, lastSyncAt: null, lastLoginAt: new Date() } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    await db.portalAccess.updateMany({ where: { organizationId: a.org.id }, data: { enabled: false } });
  });

  it("três falhas de rede não tiram da agenda: espera e volta sozinho", async () => {
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[0]!, kind: "LOGIN_TEST", attempts: 2, summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    await runJob((await next()).id, deps(fail("NETWORK", true)));
    const after = await access(ids[0]!);
    expect(after).toMatchObject({ status: "CONNECTED", failureCount: 1, lastSyncAt: null });
    expect(after.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    await enqueueDuePjeSyncs(new Date(), { force: true });
    expect(await db.robotJob.count({ where: { accessId: ids[0]!, status: "QUEUED" } })).toBe(0);
    await enqueueDuePjeSyncs(new Date(Date.now() + 3 * 60_000), { force: true });
    expect(await db.robotJob.count({ where: { accessId: ids[0]!, status: "QUEUED", kind: "SYNC_PORTFOLIO" } })).toBe(1);
  });

  it("senha recusada tira da fila os testes dos outros tribunais da mesma credencial", async () => {
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[0]!, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    const claimed = await next();
    const waiting = await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[1]!, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    await runJob(claimed.id, deps(fail("BAD_CREDENTIALS", false)));
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe("FAILED");
    expect((await access(ids[1]!)).status).toBe("NEEDS_ACTION");
  });

  it("certificado A1 que não abre pede a pessoa, sem repetir", async () => {
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[0]!, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    const out = await runJob((await next()).id, deps(fail("NETWORK", true), { openPage: async () => { throw new CertificateOpenError(); } }));
    expect(out.status).toBe("WAITING_PERSON");
    expect((await access(ids[0]!)).status).toBe("NEEDS_ACTION");
  });

  it("credencial trocada durante o trabalho: não pausa os irmãos nem sobrescreve o status", async () => {
    await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[0]!, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    const claimed = await next();
    const identityId = (await access(ids[0]!)).identityId!;
    const old = (await db.portalIdentity.findUniqueOrThrow({ where: { id: identityId } })).secretEnc;
    await runJob(claimed.id, deps(fail("BAD_CREDENTIALS", false), { login: async () => {
      await db.portalIdentity.update({ where: { id: identityId }, data: { secretEnc: `${old} ` } });
      return fail("BAD_CREDENTIALS", false);
    } }));
    expect((await access(ids[0]!)).status).toBe("CONNECTED");
    expect((await access(ids[1]!)).status).toBe("CONNECTED");
    await db.portalIdentity.update({ where: { id: identityId }, data: { secretEnc: old } });
  });

  it("quem esperava a vez não tenta a senha depois que ela foi recusada em outro tribunal", async () => {
    for (const id of ids) await db.robotJob.create({ data: { organizationId: a.org.id, accessId: id, kind: "LOGIN_TEST", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    const [first, second] = [await next(), await next()];
    let logins = 0;
    const d = deps(fail("BAD_CREDENTIALS", false), { login: async () => { logins += 1; await new Promise((r) => setTimeout(r, 200)); return fail("BAD_CREDENTIALS", false); } });
    await Promise.all([runJob(first.id, d), runJob(second.id, d)]);
    expect(logins).toBe(1);
    expect((await access(ids[0]!)).status).toBe("NEEDS_ACTION");
    expect((await access(ids[1]!)).status).toBe("NEEDS_ACTION");
  });

  it("sinal de vida fica em uma única linha", async () => {
    await beatRobotHeartbeat(new Date(Date.now() - 60_000));
    await beatRobotHeartbeat();
    const rows = await db.jobRun.findMany({ where: { job: ROBOT_HEARTBEAT_JOB } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "OK" });
  });

  // por último: o login pendurado segura a vez da chave do autenticador
  it("trabalho pendurado é encerrado no prazo e o acesso continua na agenda", async () => {
    const j = await db.robotJob.create({ data: { organizationId: a.org.id, accessId: ids[0]!, kind: "LOGIN_TEST", attempts: 2, summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
    await next();
    const out = await runJob(j.id, deps(fail("NETWORK", true), { login: () => new Promise(() => undefined), jobLimitMs: 200, jobGraceMs: 200 }));
    expect(out.status).toBe("FAILED");
    expect(await access(ids[0]!)).toMatchObject({ status: "CONNECTED", failureCount: 1 });
  });
});
