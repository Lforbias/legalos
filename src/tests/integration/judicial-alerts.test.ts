import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { digestFor, runJudicialAlerts } from "@/server/services/judicial-alerts.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("avisos judiciais: intimação ao responsável, falha de captura ao administrador e resumo diário", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let caseId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("jud-alert");
    lawyer = await addMember(A.org.id, "LAWYER", "jud-alert-law");
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Maria x Empresa", number: "1000123-45.2026.5.02.0001", createdById: A.ctx.userId } });
    caseId = c.id;
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId, userId: lawyer.ctx.userId, role: "RESPONSIBLE" } });
  });

  it("intimação nova vai só para o responsável do processo, uma vez", async () => {
    const n = await db.courtNotice.create({ data: { organizationId: A.org.id, caseId, caseNumber: "1000123-45.2026.5.02.0001", title: "Intimação para manifestação", content: "Manifeste-se em 5 dias.", receivedAt: new Date(), contentHash: `h-${Date.now()}`, sourceSystem: "pje", courtCode: "TRT2" } });
    await runJudicialAlerts(new Date());
    const mine = await db.notification.findMany({ where: { organizationId: A.org.id, kind: "judicial.notice" } });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ userId: lawyer.ctx.userId, link: `/escritorio/juridico/publicacoes/${n.id}` });
    expect(mine[0]!.title).toMatch(/Intimação nova: Maria x Empresa/);
    await runJudicialAlerts(new Date());
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "judicial.notice" } })).toBe(1);
  });

  it("quem desliga o aviso não recebe", async () => {
    await db.pushPreference.create({ data: { organizationId: A.org.id, userId: lawyer.ctx.userId, noticeAlerts: false } });
    await db.courtNotice.create({ data: { organizationId: A.org.id, caseId, title: "Outra", content: "x", receivedAt: new Date(), contentHash: `h2-${Date.now()}`, sourceSystem: "djen" } });
    await runJudicialAlerts(new Date());
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "judicial.notice" } })).toBe(1);
    await db.pushPreference.update({ where: { organizationId_userId: { organizationId: A.org.id, userId: lawyer.ctx.userId } }, data: { noticeAlerts: true } });
  });

  it("movimentação nova do tribunal avisa o responsável; histórico antigo não", async () => {
    await db.caseEvent.create({ data: { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Audiência designada", occurredAt: new Date(), externalKey: "court:t:1" } });
    await db.caseEvent.create({ data: { organizationId: A.org.id, caseId, source: "IMPORTED", kind: "COURT_MOVEMENT", title: "Distribuído", occurredAt: new Date("2024-01-10T12:00:00Z"), externalKey: "court:t:0" } });
    await runJudicialAlerts(new Date());
    const mov = await db.notification.findMany({ where: { organizationId: A.org.id, kind: "judicial.movement" } });
    expect(mov).toHaveLength(1);
    expect(mov[0]!.body).toMatch(/Audiência designada/);
  });

  it("login recusado no tribunal avisa quem administra, não o advogado", async () => {
    await db.portalAccess.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, system: "pje", target: "trt2-1g", label: "TRT2 · 1º grau", authMethod: "PASSWORD_OTP", secretEnc: "x", status: "ERROR", statusMessage: "O tribunal recusou o login.", statusAt: new Date(), enabled: true } });
    await runJudicialAlerts(new Date());
    const alerts = await db.notification.findMany({ where: { organizationId: A.org.id, kind: "judicial.capture_problem" } });
    expect(alerts.map((a) => a.userId)).toEqual([A.ctx.userId]);
    expect(alerts[0]!.title).toMatch(/TRT2/);
  });

  it("eproc conectado sem ler as intimações há mais de um dia avisa quem administra", async () => {
    const hAgo = (h: number) => new Date(Date.now() - h * 3600_000);
    const mk = (target: string, lastNoticesAt: Date) => db.portalAccess.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, system: "eproc-portal", target, label: `Eproc ${target}`, authMethod: "PASSWORD_OTP", secretEnc: "x", status: "CONNECTED", statusAt: new Date(), enabled: true, lastLoginAt: new Date(), lastNoticesAt } });
    await mk("tjsp-2g", hAgo(30));
    await mk("tjsp-1g", hAgo(1));
    await runJudicialAlerts(new Date());
    const titles = (await db.notification.findMany({ where: { organizationId: A.org.id, dedupeKey: { startsWith: "eproc-notices:" } } })).map((a) => a.title);
    expect(titles).toEqual(["Intimações não lidas: Eproc tjsp-2g"]);
    await db.portalAccess.deleteMany({ where: { organizationId: A.org.id, system: "eproc-portal" } });
  });

  it("bloqueio do firewall repetido avisa quem administra mesmo com o acesso conectado", async () => {
    const mk = (target: string, failureCount: number) => db.portalAccess.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, system: "pje", target, label: `PJe ${target}`, authMethod: "PASSWORD_OTP", secretEnc: "x", status: "CONNECTED", statusAt: new Date(), enabled: true, lastLoginAt: new Date(), failureCount, statusMessage: "O firewall do tribunal bloqueou o acesso (HTTP 403). A sessão guardada foi mantida." } });
    await mk("trt9-1g", 2);
    await mk("trt9-2g", 1);
    const { captureProblems } = await import("@/server/services/judicial-alerts.service");
    const labels = (await captureProblems(A.org.id, new Date())).accesses.map((a) => a.label);
    expect(labels).toContain("PJe trt9-1g");
    expect(labels).not.toContain("PJe trt9-2g");
    await db.portalAccess.deleteMany({ where: { organizationId: A.org.id, target: { startsWith: "trt9-" } } });
  });

  it("rotina parada por um dia ainda avisa o que ficou para trás, sem repetir", async () => {
    const before = await db.notification.count({ where: { organizationId: A.org.id, kind: "judicial.notice" } });
    await db.courtNotice.create({ data: { organizationId: A.org.id, caseId, title: "Antiga", content: "y", receivedAt: new Date(), createdAt: new Date(Date.now() - 30 * 3600_000), contentHash: `h3-${Date.now()}`, sourceSystem: "pje" } });
    await runJudicialAlerts(new Date());
    await runJudicialAlerts(new Date());
    expect(await db.notification.count({ where: { organizationId: A.org.id, kind: "judicial.notice" } })).toBe(before + 1);
  });

  it("acesso desligado pelo robô (conta bloqueada) continua avisando; desligado por uma pessoa não", async () => {
    const mk = (target: string) => db.portalAccess.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, system: "pje", target, label: `Bloqueio ${target}`, authMethod: "PASSWORD_OTP", secretEnc: "x", status: "NEEDS_ACTION", statusAt: new Date(), enabled: false } });
    const blocked = await mk("trt4-1g");
    await db.robotJob.create({ data: { organizationId: A.org.id, accessId: blocked.id, kind: "LOGIN_TEST", status: "WAITING_PERSON", summary: { code: "ACCOUNT_BLOCKED" } } });
    await mk("trt9-1g");
    await runJudicialAlerts(new Date());
    const titles = (await db.notification.findMany({ where: { organizationId: A.org.id, kind: "judicial.capture_problem" } })).map((a) => a.title).join("|");
    expect(titles).toContain("Acesso desligado pelo robô: Bloqueio trt4-1g");
    expect(titles).not.toContain("trt9-1g");
  });

  it("monitores parados viram um só aviso; o de cliente tem limite maior", async () => {
    const hAgo = (h: number) => new Date(Date.now() - h * 3600_000);
    const client = await db.client.create({ data: { organizationId: A.org.id, name: "Cliente", type: "PERSON" } as never });
    const mk = (label: string, oab: string, h: number, clientId?: string) => db.djenMonitor.create({ data: { organizationId: A.org.id, label, oabNumber: oab, oabUf: "SP", clientId, lastSuccessAt: hAgo(h), createdById: A.ctx.userId } });
    await mk("OAB um", "1", 30);
    await mk("OAB dois", "2", 30);
    await mk("Cliente em dia", "3", 22, client.id);
    await runJudicialAlerts(new Date());
    await runJudicialAlerts(new Date());
    const djen = await db.notification.findMany({ where: { organizationId: A.org.id, dedupeKey: { startsWith: "djen-stalled:" } } });
    expect(djen).toHaveLength(1);
    expect(djen[0]!.body).toContain("OAB dois");
    expect(djen[0]!.body).not.toContain("Cliente em dia");
    await db.djenMonitor.deleteMany({ where: { organizationId: A.org.id } });
  });

  it("resumo diário junta intimações, prazos e problemas de captura", async () => {
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    await db.deadline.create({ data: { organizationId: A.org.id, caseId, title: "Manifestação", kind: "Manifestação", dueDate: tomorrow, responsibleId: lawyer.ctx.userId, createdById: A.ctx.userId } });
    const law = await digestFor(A.org.id, lawyer.ctx.userId, "America/Sao_Paulo", new Date(), false);
    expect(law.lines.join("\n")).toMatch(/Intimações\/publicações a tratar/);
    expect(law.lines.join("\n")).toMatch(/Manifestação/);
    expect(law.lines.join("\n")).not.toMatch(/Captura/);
    const adm = await digestFor(A.org.id, A.ctx.userId, "America/Sao_Paulo", new Date(), true);
    expect(adm.lines.join("\n")).toMatch(/TRT2/);
  });
});
