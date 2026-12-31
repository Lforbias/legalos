import { createHash, verify, X509Certificate } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// como em produção: Box desligado, a fila só aceita os fluxos autorizados do piloto
vi.unmock("@/lib/box-retirement");
import { db } from "@/lib/db/client";
import { totpCode, totpStep } from "@/lib/security/totp";
import { ESAJ_LOGIN_URL, ESAJ_SERVICE } from "@/lib/robots/esaj/cas-login";
import { claimNextJob, runJob, type RobotDeps } from "@/server/robots/pje-runner";
import { connectPje, enableEsaj, getMyPjeIdentity } from "@/server/services/portal-access.service";
import { uploadCertificate } from "@/server/services/certificate.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, makeOrgWithOwner } from "./helpers";

const HASH = createHash("sha256").update("desafio").digest("base64");
const loginPage = (extra = "") => `<html><script>$.saj.cas.hashDesafio = '${HASH}'; $.saj.cas.DuploFatorHabilitado = false || false;</script>${extra}
<form id="formCertificado" action="/sajcas/login;jsessionid=Z.sajcas?service=x" method="post">
<input type="hidden" name="lt" value=""/><input type="hidden" name="execution" value="e1"/><input type="hidden" name="_eventId" value="submit"/>
<input type="hidden" name="certificadoSelecionado"/><input type="hidden" name="signature"/></form></html>`;

/** e-SAJ falso: aceita só assinatura válida do certificado enviado. */
function fakeEsaj(mode: "verify" | "untrusted") {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url === ESAJ_LOGIN_URL) return new Response(loginPage(), { status: 200 });
    if (url.includes("/sajcas/login;jsessionid=") && init?.method === "POST") {
      const body = new URLSearchParams(String(init.body));
      const cert = new X509Certificate(Buffer.from(body.get("certificadoSelecionado")!, "base64"));
      const ok = mode === "verify" && verify("sha256", Buffer.from("desafio"), cert.publicKey, Buffer.from(body.get("signature")!, "base64"));
      if (!ok) return new Response(loginPage(`<p class="errorMsg" role="alert">O certificado <b>ADV</b> não é confiável (padrão ICP-Brasil).</p>`), { status: 200 });
      return new Response("", { status: 302, headers: { location: `${ESAJ_SERVICE}?ticket=ST-9` } });
    }
    if (url.startsWith(ESAJ_SERVICE)) return new Response("", { status: 302, headers: { location: "/esaj/portal.do?servico=740000" } });
    if (url.includes("/esaj/portal.do")) return new Response(`<a href="/sajcas/logout">Sair</a>`, { status: 200 });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

describe("e-SAJ: login com o certificado da credencial do PJe", () => {
  let a: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  const pass = "senha-pfx-esaj";
  const deps = (fetchImpl: typeof fetch): RobotDeps => ({ openPage: async () => { throw new Error("o e-SAJ não usa navegador"); }, esajFetch: fetchImpl });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    a = await makeOrgWithOwner("esaj-cert");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = a.org.id;
    const enrollment = await startEnrollment(a.owner.id, a.owner.email);
    await confirmEnrollment(a.owner.id, totpCode(enrollment.secret, totpStep()), META);
    const cert = (await uploadCertificate(a.ctx, { file: makeTestPfx({ password: pass, cn: "ADV ESAJ:12345678909", serial: "e5a1" }), password: pass, label: "A1 e-SAJ", ownerUserId: a.owner.id }, "portal")).id;
    await expect(enableEsaj(a.ctx)).rejects.toThrow(/credencial do PJe/);
    await connectPje(a.ctx, { targets: ["trt15-1g"], certificateId: cert, otp: enrollment.secret }, "evolution");
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  afterAll(async () => {
    await db.robotJob.deleteMany({ where: { organizationId: a.org.id } });
  });

  it("liga com um clique, o robô entra por HTTP e marca como validado", async () => {
    const { id, jobId } = await enableEsaj(a.ctx);
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id } })).toMatchObject({ system: "esaj", target: "tjsp", status: "CONNECTING" });
    expect((await getMyPjeIdentity(a.ctx)).esaj).toMatchObject({ id, status: "CONNECTING" });
    const claimed = await claimNextJob(new Date(), { organizationId: a.org.id });
    expect(claimed?.id).toBe(jobId);
    const fake = fakeEsaj("verify");
    expect(await runJob(jobId, deps(fake.fetchImpl))).toEqual({ status: "DONE" });
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "CONNECTED" });
    expect((await db.robotJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe("DONE");
    for (const u of fake.urls) expect(u).not.toMatch(/intimac|receber|Hash|pastadigital/i);
  });

  it("falha de rede não vira recusa: o teste volta para a fila com espera", async () => {
    const { id, jobId } = await enableEsaj(a.ctx);
    await claimNextJob(new Date(), { organizationId: a.org.id });
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect(await runJob(jobId, deps(down))).toEqual({ status: "QUEUED" });
    const job = await db.robotJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("QUEUED");
    expect(job.runAfter.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(await db.portalAccess.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "CONNECTING", failureCount: 1 });
    await db.robotJob.delete({ where: { id: jobId } });
  });

  it("certificado recusado pelo tribunal vira pendência com a mensagem dele", async () => {
    const { id, jobId } = await enableEsaj(a.ctx);
    await claimNextJob(new Date(), { organizationId: a.org.id });
    expect(await runJob(jobId, deps(fakeEsaj("untrusted").fetchImpl))).toEqual({ status: "FAILED" });
    const row = await db.portalAccess.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("NEEDS_ACTION");
    expect(row.statusMessage).toMatch(/não é confiável/);
  });
});
