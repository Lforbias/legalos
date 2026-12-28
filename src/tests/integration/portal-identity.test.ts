import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { openBytes } from "@/lib/security/pfx";
import { totpCode, totpStep } from "@/lib/security/totp";
import type { LoginOutcome } from "@/lib/robots/pje/login";
import { claimNextJob, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { connectPje, deletePortalAccess, enablePjeTarget, getMyPjeIdentity, listMyPortalAccesses, revokePortalCertificate } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, addMember, makeOrgWithOwner } from "./helpers";

const key = () => Buffer.from(process.env.CERT_ENCRYPTION_KEY!, "base64");
const SIG = { host: "pje.trt15.jus.br", path: "/pjekz/painel", title: "Painel", headings: [], fields: [], buttons: [] };

describe("credencial única do PJe (um cadastro, vários tribunais)", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let certA: string;
  let certB: string;
  let otp: string;
  const pass = "senha-pfx-fixture";

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("portal-identity");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const enrollment = await startEnrollment(a.owner.id, a.owner.email);
    otp = enrollment.secret;
    await confirmEnrollment(a.owner.id, totpCode(otp, totpStep()), META);
    certA = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: pass, cn: "ADV A:12345678909", serial: "aa0001" }), password: pass, label: "A1 antigo", ownerUserId: a.owner.id }, "portal")).id;
    certB = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: pass, cn: "ADV A:12345678909", serial: "aa0002" }), password: pass, label: "A1 novo", ownerUserId: a.owner.id }, "portal")).id;
  });

  // não deixa trabalho na fila para os próximos arquivos de teste (rodam em sequência no mesmo banco)
  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  it("sem credencial, ligar com um clique pede o primeiro cadastro", async () => {
    expect((await getMyPjeIdentity(a.ctx)).exists).toBe(false);
    await expect(enablePjeTarget(a.ctx, "trt2-1g")).rejects.toThrow(/Cadastre primeiro/);
  });

  it("o primeiro cadastro cria a credencial; os outros tribunais ligam sem pedir nada", async () => {
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId: certA, otp }, "evolution");
    const identity = await db.portalIdentity.findFirstOrThrow({ where: { organizationId: a.org.id, userId: a.owner.id, family: "pje" } });
    expect(identity.certificateId).toBe(certA);
    expect(identity.secretEnc).not.toContain(otp);

    const { id, jobId } = await enablePjeTarget(a.ctx, "trt2-1g");
    const trt2 = await db.portalAccess.findUniqueOrThrow({ where: { id } });
    expect(trt2).toMatchObject({ identityId: identity.id, certificateId: certA, status: "CONNECTING", enabled: true });
    expect(await db.robotJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ kind: "LOGIN_TEST", status: "QUEUED" });

    const summary = await getMyPjeIdentity(a.ctx);
    expect(summary).toMatchObject({ exists: true, hasOtp: true, hasCertificate: true, certificateLabel: "A1 antigo" });
    expect(summary.tribunals.total).toBe(2);
    expect(JSON.stringify(summary)).not.toContain(otp);
  });

  it("atualizar o certificado num tribunal vale para todos os PJe do advogado", async () => {
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId: certB, otp }, "evolution");
    const rows = await db.portalAccess.findMany({ where: { organizationId: a.org.id, userId: a.owner.id, system: "pje" }, include: { identity: true } });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.identity!.certificateId).toBe(certB);
    const list = await listMyPortalAccesses(a.ctx, "evolution");
    expect(list.every((r) => r.hasCertificate && r.hasOtp)).toBe(true);
  });

  it("o robô usa a credencial única (e não a cópia antiga do acesso)", async () => {
    const trt2 = await db.portalAccess.findFirstOrThrow({ where: { organizationId: a.org.id, target: "trt2-1g" } });
    // cópia velha e quebrada no acesso: se o robô lesse dela, falharia ao abrir o cofre
    await db.portalAccess.update({ where: { id: trt2.id }, data: { secretEnc: "lixo", certificateId: null } });
    await db.robotJob.updateMany({ where: { organizationId: a.org.id, status: "QUEUED", accessId: { not: trt2.id } }, data: { status: "DONE" } });
    await db.robotJob.updateMany({ where: { accessId: trt2.id, status: "QUEUED" }, data: { runAfter: new Date() } }); // o reteste fica espaçado na fila
    let usedOtp: string | null = null;
    const deps: RobotDeps = {
      openPage: async () => ({ page: {} as Page, close: async () => undefined }),
      login: async (_page, _target, credentials) => { usedOtp = credentials.otpSecret ?? null; return { ok: true, signature: SIG } satisfies LoginOutcome; },
      probe: async () => ({ landing: SIG, panel: SIG }),
    };
    const claimed = await claimNextJob(new Date(), { organizationId: a.org.id });
    expect(claimed).not.toBeNull();
    const job = await db.robotJob.findUniqueOrThrow({ where: { id: claimed!.id } });
    expect(job.accessId).toBe(trt2.id);
    await runJob(claimed!.id, deps);
    expect(usedOtp).toBe(otp);
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: trt2.id } })).status).toBe("CONNECTED");
  });

  it("proxy recusado ao abrir o portal: tenta uma vez direto pelo servidor, sem repetir nada", async () => {
    await db.robotJob.updateMany({ where: { organizationId: a.org.id, status: "QUEUED" }, data: { status: "DONE" } });
    const { id, jobId } = await enablePjeTarget(a.ctx, "trt1-1g");
    const opened: Array<boolean | undefined> = [];
    let logins = 0;
    const deps: RobotDeps = {
      openPage: async (_cert, network) => {
        opened.push(network?.direct);
        return { page: { context: () => ({ addCookies: async () => undefined }) } as unknown as Page, close: async () => undefined, ...(network?.direct ? {} : { proxyHint: "200•••220" }) };
      },
      login: async () => {
        logins++;
        if (logins === 1) return { ok: false, code: "NETWORK", message: "O firewall recusou (HTTP 403).", retryable: false, signature: null, atOpen: true } satisfies LoginOutcome;
        return { ok: true, signature: SIG } satisfies LoginOutcome;
      },
      probe: async () => ({ landing: SIG, panel: SIG }),
    };
    const claimed = await claimNextJob(new Date(), { organizationId: a.org.id });
    expect(claimed?.id).toBe(jobId);
    await runJob(claimed!.id, deps);
    expect(opened).toEqual([undefined, true]);
    expect(logins).toBe(2);
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id } })).status).toBe("CONNECTED");
    const summary = (await db.robotJob.findUniqueOrThrow({ where: { id: jobId } })).summary as { terminalEvents?: { message: string }[] };
    const lines = (summary.terminalEvents ?? []).map((e) => e.message);
    expect(lines.some((l) => /direto pelo servidor/.test(l))).toBe(true);
    await deletePortalAccess(a.ctx, id, "evolution"); // os testes seguintes contam os acessos do escritório
  });

  it("a credencial é de cada advogado: outro membro não vê nem usa", async () => {
    const m = await addMember(a.org.id, "ADMIN", "outro-adv");
    const e = await startEnrollment(m.user.id, m.user.email);
    await confirmEnrollment(m.user.id, totpCode(e.secret, totpStep()), META);
    expect((await getMyPjeIdentity(m.ctx)).exists).toBe(false);
    await expect(enablePjeTarget(m.ctx, "trt2-1g")).rejects.toThrow(/Cadastre primeiro/);
  });

  it("a migração liga acessos antigos à credencial (backfill idempotente pelo connectPje)", async () => {
    const id = (await db.portalIdentity.findFirstOrThrow({ where: { organizationId: a.org.id, userId: a.owner.id } })).id;
    await db.portalAccess.updateMany({ where: { organizationId: a.org.id, userId: a.owner.id }, data: { identityId: null } });
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId: certB, otp }, "evolution");
    const rows = await db.portalAccess.findMany({ where: { organizationId: a.org.id, userId: a.owner.id, system: "pje" } });
    expect(rows.every((r) => r.identityId === id)).toBe(true);
    const secret = JSON.parse(openBytes(rows[0]!.secretEnc, key()).toString("utf8")) as { otpSecret: string };
    expect(secret.otpSecret).toBe(otp);
  });

  it("salvar a credencial destrava os outros tribunais e apaga a sessão antiga", async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    const other = await db.portalAccess.findFirstOrThrow({ where: { organizationId: a.org.id, userId: a.owner.id, target: "trt2-1g" } });
    await db.portalAccess.update({ where: { id: other.id }, data: { status: "NEEDS_ACTION", failureCount: 5, nextAttemptAt: new Date(Date.now() + 3_600_000) } });
    await db.portalSession.create({ data: { accessId: other.id, organizationId: a.org.id, cookiesEnc: "velha", loggedInAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000) } });
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId: certB, otp }, "evolution");
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ status: "CONNECTING", failureCount: 0, nextAttemptAt: null });
    expect(await db.portalSession.count({ where: { accessId: other.id } })).toBe(0);
    expect(await db.robotJob.count({ where: { accessId: other.id, kind: "LOGIN_TEST", status: "QUEUED" } })).toBe(1);
    await revokePortalCertificate(a.ctx, certB);
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ status: "NEEDS_ACTION" });
    expect(await db.robotJob.count({ where: { organizationId: a.org.id, status: "QUEUED" } })).toBe(0);
  });

  it("remover o último tribunal apaga a credencial; antes disso ela continua", async () => {
    const rows = await db.portalAccess.findMany({ where: { organizationId: a.org.id, userId: a.owner.id, system: "pje" }, orderBy: { target: "asc" } });
    await deletePortalAccess(a.ctx, rows[0]!.id, "evolution");
    expect((await getMyPjeIdentity(a.ctx)).exists).toBe(true);
    await deletePortalAccess(a.ctx, rows[1]!.id, "evolution");
    expect((await getMyPjeIdentity(a.ctx)).exists).toBe(false);
  });
});
