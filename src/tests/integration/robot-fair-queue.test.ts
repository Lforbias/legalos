import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { EVOLUTION_PJE_JOB_ORIGIN } from "@/lib/evolution-judicial-login";
import type { LoginOutcome } from "@/lib/robots/pje/login";
import { totpCode, totpStep } from "@/lib/security/totp";
import { claimNextJob, MAX_BROWSER_PER_TRIBUNAL, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { loadPjeSso, type StoredCookie } from "@/server/robots/pje-session";
import { connectPje, enablePjeTarget } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const SIG = { host: "pje.trt15.jus.br", path: "/pjekz/painel", title: "Painel", headings: [], fields: [], buttons: [] };
const hours = (h: number) => Math.floor(Date.now() / 1000) + h * 3600;
const cookie = (name: string, domain: string, expires = -1): StoredCookie => ({ name, value: `v-${name}`, domain, path: "/", expires, httpOnly: true, secure: true, sameSite: "Lax" });
type Org = Awaited<ReturnType<typeof makeOrgWithOwner>>;

/** Escritório com 2FA no LegalOS e credencial do PJe (certificado A1) ligada nos tribunais pedidos. */
async function officeWithPje(label: string, targets: string[]) {
  const o = await makeOrgWithOwner(label);
  process.env.EVOLUTION_PJE_LOGIN_ORGS = [process.env.EVOLUTION_PJE_LOGIN_ORGS, o.org.id].filter(Boolean).join(",");
  const e = await startEnrollment(o.owner.id, o.owner.email);
  await confirmEnrollment(o.owner.id, totpCode(e.secret, totpStep()), META);
  const certificateId = (await uploadCertificate(o.ctx, { file: makeTestPfx({ password: "p", cn: "ADV:12345678909", serial: `f${label.length}${Date.now() % 100000}` }), password: "p", label: "A1", ownerUserId: o.owner.id }, "portal")).id;
  await connectPje(o.ctx, { targets: targets.slice(0, 1), certificateId, otp: e.secret }, "evolution");
  for (const t of targets.slice(1)) await enablePjeTarget(o.ctx, t);
  return o;
}

describe("fila do robô para muitos escritórios", () => {
  const orgs: Org[] = [];
  const ids = () => orgs.map((o) => o.org.id);
  const accessOf = (o: Org, target: string) => db.portalAccess.findFirstOrThrow({ where: { organizationId: o.org.id, target } });
  const queue = async (o: Org, target: string, kind: "LOGIN_TEST" | "SYNC_PORTFOLIO" | "CHECK_UPDATES", runAfter = new Date()) =>
    db.robotJob.create({ data: { organizationId: o.org.id, accessId: (await accessOf(o, target)).id, kind, runAfter, summary: { origin: EVOLUTION_PJE_JOB_ORIGIN } } });
  const clear = () => db.robotJob.deleteMany({ where: { organizationId: { in: ids() } } });
  /** A fila só tem trabalho destes escritórios (o beforeAll encerra o que outros arquivos deixaram). */
  const claimHere = (jobClass?: "browser" | "http") => claimNextJob(new Date(), jobClass ? { jobClass } : {});

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    // piloto ligado só para os três escritórios deste teste (officeWithPje vai acrescentando)
    process.env.EVOLUTION_PJE_LOGIN_ORGS = "";
    // nada de outro arquivo na fila (os testes rodam em sequência no mesmo banco)
    await db.robotJob.updateMany({ where: { status: { in: ["QUEUED", "RUNNING"] } }, data: { status: "DONE" } });
    for (const label of ["fila-a", "fila-b", "fila-c"]) orgs.push(await officeWithPje(label, ["trt15-1g", "trt2-1g"]));
  });

  afterAll(clear);

  it("teto por tribunal somando os escritórios: três pedem o TRT15, só o teto roda ao mesmo tempo", async () => {
    await clear();
    for (const o of orgs) await queue(o, "trt15-1g", "SYNC_PORTFOLIO");
    const got = (await Promise.all(orgs.map(() => claimHere()))).filter(Boolean);
    expect(got).toHaveLength(MAX_BROWSER_PER_TRIBUNAL);
    expect(await claimHere()).toBeNull();
  });

  it("o mesmo acesso nunca roda dois trabalhos; outro tribunal do mesmo escritório roda junto", async () => {
    await clear();
    const [a] = orgs;
    await queue(a!, "trt15-1g", "SYNC_PORTFOLIO");
    await queue(a!, "trt15-1g", "LOGIN_TEST");
    await queue(a!, "trt2-1g", "SYNC_PORTFOLIO");
    const got = (await Promise.all([claimHere(), claimHere(), claimHere()])).filter(Boolean);
    expect(got).toHaveLength(2);
    const claimed = await db.robotJob.findMany({ where: { id: { in: got.map((c) => c!.id) } }, select: { accessId: true } });
    expect(new Set(claimed.map((c) => c.accessId)).size).toBe(2);
  });

  it("revezamento: quem já tem trabalho rodando não passa na frente de quem está esperando", async () => {
    await clear();
    const [a, b] = orgs;
    await queue(a!, "trt15-1g", "SYNC_PORTFOLIO");
    expect(await claimHere()).not.toBeNull(); // A está rodando no TRT15
    const older = new Date(Date.now() - 60 * 60_000);
    await queue(a!, "trt2-1g", "SYNC_PORTFOLIO", older); // A pediu antes...
    const bJob = await queue(b!, "trt2-1g", "SYNC_PORTFOLIO"); // ...mas B não tem nada rodando
    expect((await claimHere())!.id).toBe(bJob.id);
  });

  it("faixas separadas: a de HTTP só pega checagem; a de navegador nunca pega checagem", async () => {
    await clear();
    const [a, b] = orgs;
    const check = await queue(a!, "trt15-1g", "CHECK_UPDATES");
    const login = await queue(b!, "trt15-1g", "LOGIN_TEST");
    expect((await claimHere("http"))!.id).toBe(check.id);
    expect(await claimHere("http")).toBeNull();
    expect((await claimHere("browser"))!.id).toBe(login.id);
  });

  it("checagens leves têm teto próprio: navegadores lotados no tribunal não seguram a checagem", async () => {
    await clear();
    const [a, b, c] = orgs;
    await queue(a!, "trt15-1g", "SYNC_PORTFOLIO");
    await queue(b!, "trt15-1g", "SYNC_PORTFOLIO");
    expect((await Promise.all([claimHere("browser"), claimHere("browser")])).filter(Boolean)).toHaveLength(MAX_BROWSER_PER_TRIBUNAL);
    const check = await queue(c!, "trt15-1g", "CHECK_UPDATES");
    expect((await claimHere())!.id).toBe(check.id);
  });

  it("login nacional: o primeiro tribunal guarda o SSO; o segundo entra com ele; se falhar, o SSO é esquecido", async () => {
    await clear();
    const [a] = orgs;
    const identity = await db.portalIdentity.findFirstOrThrow({ where: { organizationId: a!.org.id } });
    const ssoCookies = [cookie("KEYCLOAK_SESSION", "sso.cloud.pje.jus.br", hours(12)), cookie("KEYCLOAK_IDENTITY", "sso.cloud.pje.jus.br")];
    const added: string[] = [];
    const page = (cookies: StoredCookie[]) => ({ context: () => ({ storageState: async () => ({ cookies, origins: [] }), addCookies: async (cs: StoredCookie[]) => { added.push(...cs.map((x) => x.name)); } }) }) as unknown as Page;
    const deps = (outcome: LoginOutcome, cookies: StoredCookie[]): RobotDeps => ({
      openPage: async () => ({ page: page(cookies), close: async () => undefined }),
      login: async () => outcome,
      probe: async () => ({ landing: SIG, panel: SIG }),
    });
    const ok: LoginOutcome = { ok: true, signature: SIG };

    const first = await queue(a!, "trt15-1g", "LOGIN_TEST");
    await db.robotJob.update({ where: { id: first.id }, data: { status: "RUNNING" } });
    await runJob(first.id, deps(ok, [...ssoCookies, cookie("access_token", "pje.trt15.jus.br", hours(1))]));
    expect(added).toEqual([]); // ainda não havia login nacional
    const saved = await db.portalIdentity.findUniqueOrThrow({ where: { id: identity.id } });
    expect(saved.ssoCookiesEnc).toBeTruthy();
    expect(saved.ssoCookiesEnc).not.toContain("v-KEYCLOAK_SESSION");
    expect(Math.round((saved.ssoExpiresAt!.getTime() - Date.now()) / 3_600_000)).toBe(12);
    expect((await loadPjeSso(identity.id))!.map((c) => c.name).sort()).toEqual(["KEYCLOAK_IDENTITY", "KEYCLOAK_SESSION"]);

    const second = await queue(a!, "trt2-1g", "LOGIN_TEST");
    await db.robotJob.update({ where: { id: second.id }, data: { status: "RUNNING" } });
    await runJob(second.id, deps(ok, ssoCookies));
    expect(added.sort()).toEqual(["KEYCLOAK_IDENTITY", "KEYCLOAK_SESSION"]);
    const events = JSON.stringify((await db.robotJob.findUniqueOrThrow({ where: { id: second.id } })).summary);
    expect(events).toMatch(/Reaproveitando o login nacional/);

    const third = await queue(a!, "trt2-1g", "LOGIN_TEST");
    await db.robotJob.update({ where: { id: third.id }, data: { status: "RUNNING" } });
    await runJob(third.id, deps({ ok: false, code: "OTP_REJECTED", message: "x", retryable: false, signature: SIG }, []));
    expect(await loadPjeSso(identity.id)).toBeNull();
  });
});
