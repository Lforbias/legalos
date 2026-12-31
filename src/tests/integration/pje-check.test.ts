import type { APIRequestContext, Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { KzApiError } from "@/lib/robots/pje/kz-api";
import { getPjeTarget } from "@/lib/robots/pje/targets";
import { totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob, enqueueDuePjeSyncs, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { loadPjeSession, savePjeSession, type StoredCookie } from "@/server/robots/pje-session";
import type { KzAcervoSummary } from "@/server/robots/pje-kz-sync";
import { connectPje } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const T15 = getPjeTarget("trt15-1g")!;
const hours = (h: number) => Math.floor(Date.now() / 1000) + h * 3600;
const cookie = (name: string, domain: string, expires = -1): StoredCookie => ({ name, value: `v-${name}`, domain, path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax" });
const fakeContext = (cookies: StoredCookie[]) => ({ storageState: async () => ({ cookies, origins: [] }) }) as unknown as APIRequestContext;
const summary = (over: Partial<KzAcervoSummary> = {}): KzAcervoSummary => ({
  total: 3, active: 3, archived: 0, listComplete: true, imported: 0, linked: 3, casesSynced: 2, casesFailed: 0, casesLeft: 0,
  newEvents: 4, newDocuments: 1, pendingDocuments: 0, blockedDocuments: 0, notices: 1, newNotices: 1, painelUserId: 777, mode: "check", message: "Checagem TRT15/PJe: ok", ...over,
});

describe("checagem leve do PJe (sessão guardada, sem navegador)", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accessId: string;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("pje-check");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const e = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(e.secret, totpStep()), META);
    const certificateId = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: "cc01" }), password: "p", label: "A1", ownerUserId: a.owner.id }, "portal")).id;
    accessId = (await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId, otp: e.secret }, "evolution")).ids[0]!;
  });

  // não deixa trabalho na fila para os próximos arquivos de teste (rodam em sequência no mesmo banco)
  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  beforeEach(async () => {
    // o agendador é global e a ordem dos arquivos varia: acessos deixados por outros testes não entram na conta
    await db.portalAccess.updateMany({ where: { id: { not: accessId } }, data: { enabled: false } });
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
    await db.portalSession.deleteMany({ where: { accessId } });
    await db.portalAccess.update({ where: { id: accessId }, data: { status: "CONNECTED", enabled: true, lastSyncAt: new Date(Date.now() - 2 * 3_600_000) } });
  });

  it("guarda só os cookies do tribunal e do SSO, cifrados, com a validade do refresh_token", async () => {
    await savePjeSession({ accessId, organizationId: a.org.id, target: T15, painelUserId: 777, loggedIn: true, context: fakeContext([cookie("access_token", "pje.trt15.jus.br", hours(1)), cookie("refresh_token", "pje.trt15.jus.br", hours(12)), cookie("KEYCLOAK_IDENTITY", "sso.cloud.pje.jus.br"), cookie("lixo", "exemplo.com")]) });
    const row = await db.portalSession.findUniqueOrThrow({ where: { accessId } });
    expect(row.cookiesEnc).not.toContain("v-refresh_token");
    expect(Math.round((row.expiresAt.getTime() - Date.now()) / 3_600_000)).toBe(12);
    const live = await loadPjeSession(accessId);
    expect(live?.painelUserId).toBe(777);
    expect(live?.cookies.map((c) => c.name).sort()).toEqual(["KEYCLOAK_IDENTITY", "access_token", "refresh_token"]);
  });

  it("agendador: sem sessão agenda login com navegador; com sessão viva agenda checagem sem navegador", async () => {
    expect(await enqueueDuePjeSyncs(new Date(), { force: true })).toBe(1);
    expect((await db.robotJob.findFirstOrThrow({ where: { accessId } })).kind).toBe("SYNC_PORTFOLIO");
    await db.robotJob.deleteMany({ where: { accessId } });
    await savePjeSession({ accessId, organizationId: a.org.id, target: T15, painelUserId: 777, context: fakeContext([cookie("refresh_token", "pje.trt15.jus.br", hours(10))]) });
    expect(await enqueueDuePjeSyncs(new Date(), { force: true })).toBe(1);
    expect((await db.robotJob.findFirstOrThrow({ where: { accessId } })).kind).toBe("CHECK_UPDATES");
    // não duplica trabalho aberto
    expect(await enqueueDuePjeSyncs(new Date(), { force: true })).toBe(0);
  });

  it("checagem roda sem abrir navegador, no modo check, e renova a sessão guardada", async () => {
    await savePjeSession({ accessId, organizationId: a.org.id, target: T15, painelUserId: 777, context: fakeContext([cookie("refresh_token", "pje.trt15.jus.br", hours(10))]) });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    let mode: string | undefined;
    let painel: number | undefined;
    const deps: RobotDeps = {
      openPage: async () => { throw new Error("não deveria abrir navegador"); },
      openPjeHttp: async () => ({ request: fakeContext([cookie("refresh_token", "pje.trt15.jus.br", hours(11)), cookie("access_token", "pje.trt15.jus.br", hours(1))]), close: async () => undefined }),
      syncPjeAcervo: async (opts) => { mode = opts.mode; painel = opts.http?.painelUserId; return summary(); },
    };
    const c = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    expect(await runJob(c.id, deps)).toEqual({ status: "DONE" });
    expect(mode).toBe("check");
    expect(painel).toBe(777);
    const access = await db.portalAccess.findUniqueOrThrow({ where: { id: accessId } });
    expect(access.statusMessage).toMatch(/^Checado em .*4 movimentação\(ões\), 1 documento\(s\) e 1 intimação/);
    expect(Date.now() - access.lastSyncAt!.getTime()).toBeLessThan(60_000);
    expect((await loadPjeSession(accessId))!.cookies.map((k) => k.name)).toContain("access_token");
  });

  it("PJe recusa a sessão: descarta e agenda login com navegador na hora", async () => {
    await savePjeSession({ accessId, organizationId: a.org.id, target: T15, painelUserId: 777, context: fakeContext([cookie("refresh_token", "pje.trt15.jus.br", hours(10))]) });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    const deps: RobotDeps = {
      openPage: async () => ({ page: {} as Page, close: async () => undefined }),
      openPjeHttp: async () => ({ request: fakeContext([]), close: async () => undefined }),
      syncPjeAcervo: async () => { throw new KzApiError("O PJe encerrou a sessão do robô.", 401); },
    };
    const c = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    expect(await runJob(c.id, deps)).toEqual({ status: "DONE" });
    expect(await loadPjeSession(accessId)).toBeNull();
    const row = await db.portalSession.findUniqueOrThrow({ where: { accessId } });
    expect(row.painelUserId).toBe(777); // alternativa do próximo login se a tela do painel não responder
    const next = await db.robotJob.findFirstOrThrow({ where: { accessId, status: "QUEUED" } });
    expect(next.kind).toBe("SYNC_PORTFOLIO");
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: c.id } })).summary).toMatchObject({ code: "SESSION_EXPIRED" });
  });

  it("sessão vencida no momento da checagem: não tenta, agenda login", async () => {
    await savePjeSession({ accessId, organizationId: a.org.id, target: T15, painelUserId: 777, context: fakeContext([cookie("refresh_token", "pje.trt15.jus.br", hours(10))]) });
    await enqueueDuePjeSyncs(new Date(), { force: true });
    await db.portalSession.update({ where: { accessId }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    let opened = false;
    const deps: RobotDeps = { openPage: async () => { throw new Error("x"); }, openPjeHttp: async () => { opened = true; return { request: fakeContext([]), close: async () => undefined }; } };
    const c = (await claimNextJob(new Date(), { organizationId: a.org.id }))!;
    await runJob(c.id, deps);
    expect(opened).toBe(false);
    expect((await db.robotJob.findFirstOrThrow({ where: { accessId, status: "QUEUED" } })).kind).toBe("SYNC_PORTFOLIO");
  });
});
