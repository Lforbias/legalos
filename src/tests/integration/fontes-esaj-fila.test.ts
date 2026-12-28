/**
 * T1/T2: com o Box desligado (valor de produção), o "Ligar e-SAJ" precisa sair da fila. Este arquivo desfaz o mock de
 * BOX_AVAILABLE=true do setup.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob } from "@/server/robots/pje-runner";
import { connectPje, enableEsaj } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { linkageOverview } from "@/server/services/court-linkage.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

vi.unmock("@/lib/box-retirement");

describe("e-SAJ na fila com o Box desligado", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("esaj-fila");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "e5f1" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId, otp: e.secret }, "evolution");
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  it("o robô pega o teste de login do e-SAJ e a tela não diz que o robô parou", async () => {
    const { jobId } = await enableEsaj(a.ctx);
    const later = new Date(Date.now() + 20 * 60_000);
    expect((await claimNextJob(later, { organizationId: a.org.id }))?.id).toBe(jobId);
    await db.jobRun.deleteMany({ where: { job: "robot-heartbeat" } }); // sinal deixado por outros testes
    expect((await linkageOverview(a.ctx, later)).workerStalled).toBe(false);
  });

  it("item 5: teste do e-SAJ esquecido na fila é cancelado, não vira login no deploy", async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    const { id, jobId } = await enableEsaj(a.ctx);
    await db.robotJob.update({ where: { id: jobId }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000), runAfter: new Date(Date.now() - 3 * 86_400_000) } });
    expect(await claimNextJob(new Date(), { organizationId: a.org.id })).toBeNull();
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("FAILED");
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "ERROR", statusMessage: expect.stringMatching(/expirou/) });
  });

  it("clique novo não reaproveita um pedido parado há mais de 30 min", async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    const old = await enableEsaj(a.ctx);
    await db.robotJob.update({ where: { id: old.jobId }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    const fresh = await enableEsaj(a.ctx);
    expect(fresh.jobId).not.toBe(old.jobId);
    expect((await claimNextJob(new Date(), { organizationId: a.org.id }))?.id).toBe(fresh.jobId);
  });
});
