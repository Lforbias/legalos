/** Regressões dos relatórios de "Fontes e conexões" (docs/juridico-fontes): estados, cobertura e catálogo. */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { computeCnjCheck } from "@/lib/validation/br-documents";
import { coverageOverview, linkageOverview, recommendedPjeTargets } from "@/server/services/court-linkage.service";
import { listConnectionsAction } from "@/modules/court-catalog/connection-actions";
import { listCourtCatalog } from "@/server/services/court-catalog.service";
import { eprocCaseIds, requestEprocCaseSync } from "@/server/services/eproc-case-sync.service";
import { deletePortalAccess } from "@/server/services/portal-access.service";
import { recoverStuckJobs } from "@/server/robots/pje-runner";
import { addMember, makeOrgWithOwner } from "./helpers";

vi.mock("server-only", () => ({}));
const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/session", () => ({ requireTenant: async () => ({ ctx: session.ctx }) }));

type Org = Awaited<ReturnType<typeof makeOrgWithOwner>>;
const DAY = 86_400_000;
const cnj = (seq: number, segment: string, court: string, origin = "0001") => {
  const sequence = String(seq).padStart(7, "0");
  return `${sequence}-${computeCnjCheck({ sequence, year: "2025", segment, court, origin })}.2025.${segment}.${court}.${origin}`;
};
const trt2 = (n: number) => cnj(n, "5", "02");
const mkCase = (o: Org, number: string, extra: Record<string, unknown> = {}) =>
  db.case.create({ data: { organizationId: o.org.id, title: `Caso ${number}`, number, createdById: o.ctx.userId, ...extra } });
const mkAccess = (o: Org, target: string, status: string, extra: Record<string, unknown> = {}) =>
  db.portalAccess.create({ data: { organizationId: o.org.id, userId: o.ctx.userId, system: target.startsWith("tj") || target.startsWith("trf2") ? "eproc-portal" : "pje", target, label: target, authMethod: "CERTIFICATE", secretEnc: "x", status, ...extra } });
const mkSync = (o: Org, caseId: string, at: Date, status = "complete") =>
  db.courtSync.create({ data: { organizationId: o.org.id, caseId, source: "pje", externalSyncId: `s-${caseId}-${at.getTime()}`, contractVersion: "1", status, eventsCoverage: "complete", documentsCoverage: "complete", counts: {}, processMetadata: {}, documentManifest: [], startedAt: at, retrievedAt: at } });
const court = async (o: Org, code: string) => (await linkageOverview(o.ctx)).courts.find((c) => c.court === code)!;

describe("diagnóstico por tribunal", () => {
  let o: Org;
  let caseId: string;
  beforeAll(async () => {
    o = await makeOrgWithOwner("fontes-diag");
    caseId = (await mkCase(o, trt2(1))).id;
  });
  const reset = async () => {
    await db.robotJob.deleteMany({ where: { organizationId: o.org.id } });
    await db.portalAccess.deleteMany({ where: { organizationId: o.org.id } });
    await db.courtSync.deleteMany({ where: { organizationId: o.org.id } });
  };

  it("S1: dados parados há 60 dias não são 'funcionando'", async () => {
    await reset();
    await mkAccess(o, "trt2-1g", "CONNECTED");
    await mkSync(o, caseId, new Date(Date.now() - 60 * DAY));
    expect((await court(o, "TRT2")).diagnosis).toMatchObject({ tone: "warning", title: "Dados parados" });
  });

  it("S2: acesso bom não esconde o recusado", async () => {
    await reset();
    await mkAccess(o, "trt2-1g", "CONNECTED");
    await mkAccess(o, "trt2-2g", "NEEDS_ACTION", { statusMessage: "O tribunal recusou a senha: login inválido." });
    await mkSync(o, caseId, new Date());
    expect((await court(o, "TRT2")).diagnosis).toMatchObject({ tone: "error", title: "Um dos acessos falhou" });
  });

  it("S3: sincronização com falha não conta como sucesso", async () => {
    await reset();
    await mkAccess(o, "trt2-1g", "CONNECTED");
    await mkSync(o, caseId, new Date(), "failed");
    const row = await court(o, "TRT2");
    expect(row).toMatchObject({ synced: 0, failed: 1 });
    expect(row.diagnosis.tone).toBe("warning");
  });

  it("S4: tribunal ligado sem processo não aparece verde", async () => {
    await reset();
    await mkAccess(o, "trt15-1g", "CONNECTED");
    expect((await court(o, "TRT15")).diagnosis.tone).toBe("neutral");
  });

  it("T3/S6: importação e teste em andamento não são erro", async () => {
    for (const status of ["SYNCING", "CONNECTING"]) {
      await reset();
      await mkAccess(o, "trt2-1g", status);
      const row = await court(o, "TRT2");
      expect(row.diagnosis.tone).toBe("neutral");
      expect(row.inProgress).toBe(true);
    }
  });

  it("S8: a falha de um acesso não some depois de 400 trabalhos de outro", async () => {
    await reset();
    const a = await mkAccess(o, "trt2-1g", "CONNECTED");
    const other = await mkAccess(o, "trt15-1g", "CONNECTED");
    await mkSync(o, caseId, new Date());
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: a.id, kind: "SYNC_PORTFOLIO", status: "FAILED", message: "Login validado; a importação do acervo falhou: o plano permite até 10 processos.", createdAt: new Date(Date.now() - 2 * DAY) } });
    await db.robotJob.createMany({ data: Array.from({ length: 401 }, () => ({ organizationId: o.org.id, accessId: other.id, kind: "CHECK_UPDATES", status: "DONE" })) });
    const d = (await court(o, "TRT2")).diagnosis;
    expect(d.title).toBe("Login ok, mas a leitura do acervo falhou");
    expect(d.detail).toMatch(/plano permite/);
  });

  it("S14: falha do PJe em um processo aparece com o motivo", async () => {
    await reset();
    const a = await mkAccess(o, "trt2-1g", "CONNECTED");
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: a.id, kind: "CHECK_UPDATES", status: "DONE", summary: { pjeAcervo: { caseResults: { [caseId]: { ok: false, message: "segredo de justiça", at: new Date().toISOString() } } } } } });
    const row = await court(o, "TRT2");
    expect(row.failed).toBe(1);
    expect(row.problemCases[0]?.lastAttempt?.reason).toMatch(/sigiloso/);
  });

  it("T13: trabalho interrompido 3 vezes libera o acesso", async () => {
    await reset();
    const a = await mkAccess(o, "trt2-1g", "SYNCING", { lastLoginAt: new Date() });
    const b = await mkAccess(o, "trt15-1g", "CONNECTING");
    const old = new Date(Date.now() - 3_600_000);
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: a.id, kind: "SYNC_PORTFOLIO", status: "RUNNING", attempts: 3, startedAt: old } });
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: b.id, kind: "LOGIN_TEST", status: "RUNNING", attempts: 3, startedAt: old } });
    await recoverStuckJobs();
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("CONNECTED");
    expect((await db.portalAccess.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("ERROR");
  });

  it("T7: TRF1, fora do recorte, não é oferecido como conector", async () => {
    await reset();
    await mkCase(o, cnj(7, "4", "01"));
    const row = await court(o, "TRF1");
    expect(row.connectors).toHaveLength(0);
    expect(row.diagnosis.title).toBe("Sem robô para este tribunal");
  });

  it("T23/S19: Justiça Militar usa a sigla do catálogo e arquivado não conta", async () => {
    await mkCase(o, cnj(8, "9", "26"));
    await mkCase(o, cnj(9, "5", "04"), { status: "ARCHIVED" });
    const courts = (await linkageOverview(o.ctx)).courts.map((c) => c.court);
    expect(courts).toContain("TJMSP");
    expect(courts).not.toContain("TRT4");
    expect((await coverageOverview(o.ctx)).uncovered.map((c) => c.court)).not.toContain("TRT4");
  });

  it("S10: processo sigiloso não aparece para quem não o vê", async () => {
    await mkCase(o, trt2(50), { confidential: true, title: "SEGREDO" });
    const { ctx } = await addMember(o.org.id, "LAWYER", "sem-acesso");
    const limited = { ...ctx, permissions: new Set([...ctx.permissions, "integrations:manage"]) } as typeof ctx;
    expect(JSON.stringify([await linkageOverview(limited), await coverageOverview(limited)])).not.toContain("SEGREDO");
    expect(JSON.stringify(await coverageOverview(o.ctx))).toContain("SEGREDO");
  });

  it("S12: a consulta pública do e-SAJ sozinha não conta como processo coberto", async () => {
    await reset();
    const state = JSON.stringify({ lastStatus: "OK", lastSyncAt: new Date().toISOString() });
    await db.$executeRaw`INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at) VALUES (${o.org.id}::uuid, ${caseId}::uuid, 'esaj-tjsp-1g', ${state}::jsonb, now())`;
    expect((await coverageOverview(o.ctx)).uncovered.map((c) => c.caseId)).toContain(caseId);
  });

  it("item 2: e-SAJ recusado não derruba o TJSP com eproc sincronizado", async () => {
    await reset();
    const sp = await mkCase(o, cnj(60, "8", "26"));
    await mkAccess(o, "tjsp-1g", "CONNECTED");
    await mkSync(o, sp.id, new Date());
    const esaj = await db.portalAccess.create({ data: { organizationId: o.org.id, userId: o.ctx.userId, system: "esaj", target: "tjsp", label: "e-SAJ", authMethod: "CERTIFICATE", secretEnc: "x", status: "NEEDS_ACTION", statusMessage: "certificado recusado" } });
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: esaj.id, kind: "LOGIN_TEST", status: "FAILED", message: "certificado recusado" } });
    expect((await court(o, "TJSP")).diagnosis).toMatchObject({ tone: "ok" });
    await reset();
  });

  it("item 6: sigiloso não entra nos recomendados nem no registro técnico", async () => {
    await reset();
    const number = cnj(61, "5", "15");
    await mkCase(o, number, { confidential: true });
    const { ctx } = await addMember(o.org.id, "LAWYER", "registro");
    const limited = { ...ctx, permissions: new Set([...ctx.permissions, "integrations:manage"]) } as typeof ctx;
    expect((await recommendedPjeTargets(limited)).map((t) => t.court)).not.toContain("TRT15");
    const access = await db.portalAccess.create({ data: { organizationId: o.org.id, userId: limited.userId, system: "pje", target: "trt2-1g", label: "TRT2", authMethod: "CERTIFICATE", secretEnc: "x", statusMessage: `falha no ${number}` } });
    await db.robotJob.create({ data: { organizationId: o.org.id, accessId: access.id, kind: "SYNC_PORTFOLIO", status: "DONE", summary: { terminalEvents: [{ at: new Date().toISOString(), level: "INFO", message: `${number.replace(/\D/g, "")}: 1 movimentação` }, { at: new Date().toISOString(), level: "INFO", message: `${number}: ok` }] } } });
    session.ctx = limited;
    const r = await listConnectionsAction();
    expect(r.ok).toBe(true);
    const text = JSON.stringify(r);
    expect(text).toContain("(processo restrito)");
    expect(text).not.toContain(number);
    expect(text).not.toContain(number.replace(/\D/g, ""));
  });

  it("S9: o e-SAJ pode ser removido pela tela do PJe", async () => {
    const esaj = await db.portalAccess.create({ data: { organizationId: o.org.id, userId: o.ctx.userId, system: "esaj", target: "tjsp", label: "e-SAJ", authMethod: "CERTIFICATE", secretEnc: "x" } });
    await deletePortalAccess(o.ctx, esaj.id, "evolution");
    expect(await db.portalAccess.findUnique({ where: { id: esaj.id } })).toBeNull();
  });
});

describe("Diário: cobre só o que um monitoramento alcança (S5/T5)", () => {
  let o: Org;
  beforeAll(async () => {
    o = await makeOrgWithOwner("fontes-djen");
  });
  const monitor = (oab: string, ok: boolean) =>
    db.djenMonitor.create({ data: { organizationId: o.org.id, label: `OAB ${oab}`, oabNumber: oab, oabUf: "SP", lastSuccessAt: new Date(Date.now() - (ok ? 0 : 30 * DAY)), createdById: o.ctx.userId } });

  it("uma OAB parada não fica escondida por outra saudável", async () => {
    const mine = await mkCase(o, trt2(2));
    const other = await mkCase(o, trt2(3));
    const good = await monitor("111", true);
    await monitor("222", false);
    await db.courtNotice.create({ data: { organizationId: o.org.id, caseId: mine.id, monitorId: good.id, title: "p", content: "p", contentHash: "h1", receivedAt: new Date() } });
    const r = await coverageOverview(o.ctx);
    expect(r).toMatchObject({ djenHealthy: false, djenStalled: ["OAB 222"], covered: 1, total: 2 });
    expect(r.uncovered[0]).toMatchObject({ caseId: other.id });
    expect(r.uncovered[0]!.reason).toMatch(/OAB 222/);
  });

  it("item 3: OAB com zero à esquerda casa com o monitoramento", async () => {
    await db.djenMonitor.deleteMany({ where: { organizationId: o.org.id } });
    await monitor("12345", true);
    const other = await makeOrgWithOwner("fontes-zero");
    const c = await mkCase(other, trt2(5));
    await db.djenMonitor.create({ data: { organizationId: other.org.id, label: "OAB", oabNumber: "12345", oabUf: "SP", lastSuccessAt: new Date(), createdById: other.ctx.userId } });
    await db.professionalIdentity.create({ data: { organizationId: other.org.id, userId: other.ctx.userId, name: "Adv", oabNumber: "012345", oabUf: "SP" } });
    await db.caseMember.create({ data: { organizationId: other.org.id, caseId: c.id, userId: other.ctx.userId } });
    expect((await coverageOverview(other.ctx)).covered).toBe(1);
  });

  it("item 7: monitoramento recém-criado não é 'parado'", async () => {
    const fresh = await makeOrgWithOwner("fontes-novo");
    await mkCase(fresh, trt2(6));
    await db.djenMonitor.create({ data: { organizationId: fresh.org.id, label: "OAB nova", oabNumber: "9", oabUf: "SP", createdById: fresh.ctx.userId } });
    const r = await coverageOverview(fresh.ctx);
    expect(r).toMatchObject({ djenStalled: [], djenPending: ["OAB nova"], djenHealthy: false, covered: 0, uncoveredByCourt: { TRT2: 1 } });
    expect(r.uncovered[0]!.reason).toMatch(/primeira busca/);
  });

  it("quem atua com OAB não monitorada fica descoberto", async () => {
    await db.djenMonitor.deleteMany({ where: { organizationId: o.org.id } });
    await monitor("111", true);
    const c = await mkCase(o, trt2(4));
    await db.professionalIdentity.create({ data: { organizationId: o.org.id, userId: o.ctx.userId, name: "Adv", oabNumber: "333", oabUf: "SP" } });
    await db.caseMember.create({ data: { organizationId: o.org.id, caseId: c.id, userId: o.ctx.userId } });
    const r = await coverageOverview(o.ctx);
    expect(r.uncovered.map((x) => x.caseId)).toEqual([c.id]);
  });
});

describe("eproc e catálogo", () => {
  let o: Org;
  beforeAll(async () => {
    process.env.EVOLUTION_PJE_LOGIN_ENABLED = "1";
    o = await makeOrgWithOwner("fontes-eproc");
    process.env.EVOLUTION_PJE_LOGIN_ORGS = o.org.id;
  });

  it("T11: processo do ES vai para o eproc do ES", async () => {
    const es = await mkCase(o, cnj(10, "4", "02", "5001"));
    const rj = await mkCase(o, cnj(11, "4", "02", "5101"));
    expect(await eprocCaseIds(o.org.id, "TRF2", "trf2-es-1g")).toEqual([es.id]);
    expect(await eprocCaseIds(o.org.id, "TRF2", "trf2-rj-1g")).toEqual([rj.id]);
    await mkAccess(o, "trf2-es-1g", "CONNECTED");
    const job = await requestEprocCaseSync(o.ctx, es.id);
    expect(job.status).toBe("QUEUED");
  });

  it("T12: tribunal sem busca diz a verdade", async () => {
    const c = await mkCase(o, cnj(12, "8", "21"));
    await expect(requestEprocCaseSync(o.ctx, c.id)).rejects.toThrow(/ainda não está disponível para este tribunal/);
  });

  it("S7/T9/T10: catálogo reconhece o login feito e não pede autorização impossível", async () => {
    await mkAccess(o, "tjsp-1g", "CONNECTED");
    await db.connectorEvidence.create({ data: { organizationId: o.org.id, sourceKind: "PORTAL", sourceId: o.org.id, connectorKey: "eproc-portal", courtCode: "TJSP", operation: "validateCredentials", accessMethod: "PORTAL_ROBOT", environment: "PRODUCTION", outcome: "PASSED", summary: "ok", checkedAt: new Date() } as never });
    const list = await listCourtCatalog(o.ctx);
    expect(list.find((c) => c.code === "TJSP")?.connection).toMatchObject({ state: "PARTIAL", reason: "LOGIN_OK_SYNC" });
    expect(list.find((c) => c.code === "TJPR")?.connection).toBeNull();
  });

  it("S11: o serviço do catálogo não é exposto como ação de servidor", () => {
    expect(readFileSync("src/server/services/court-catalog.service.ts", "utf8")).not.toMatch(/^"use server"/m);
  });
});
