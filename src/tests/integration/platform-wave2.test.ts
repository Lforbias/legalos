import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { decideProposal } from "@/server/services/approvals.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { errorFingerprint, errorIssues, setErrorIssue } from "@/server/services/platform-errors.service";
import { anomalies, retentionCohorts, unusual } from "@/server/services/platform-insights.service";
import { changeOfficeOwner, endDevices, officeMembers, userDevices } from "@/server/services/platform-people.service";
import { listPlatformAudit, type PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: segunda onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w2");
    const admin = await makeUser("w2-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("troca o responsável e o antigo vira administrador", async () => {
    const other = await makeUser("w2-novo");
    const lawyer = await db.role.findFirstOrThrow({ where: { organizationId: office.org.id, key: "LAWYER" } });
    await db.membership.create({ data: { organizationId: office.org.id, userId: other.id, roleId: lawyer.id } });
    await changeOfficeOwner(pc, office.org.id, other.id);
    const members = await officeMembers(pc, office.org.id);
    expect(members.filter((m) => m.owner).map((m) => m.userId)).toEqual([other.id]);
    expect(members.find((m) => m.userId === office.owner.id)?.role).toBe("Gerente do escritório");
    await expect(changeOfficeOwner(pc, office.org.id, other.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(officeMembers({ userId: other.id, meta: META }, office.org.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lista e desconecta aparelhos, sem mexer em super-administrador", async () => {
    await db.session.create({ data: { userId: office.owner.id, tokenHash: `w2-${Date.now()}`, expiresAt: new Date(Date.now() + 86_400_000), userAgent: "Mac OS Chrome/1" } });
    expect((await userDevices(pc, office.owner.id)).length).toBeGreaterThan(0);
    await endDevices(pc, office.owner.id);
    expect(await userDevices(pc, office.owner.id)).toEqual([]);
    await expect(endDevices(pc, pc.userId)).rejects.toBeInstanceOf(ConflictError);
  });

  it("erro resolvido que volta reabre e devolve o reporte à fila", async () => {
    const message = `falha w2 ${Date.now()}`;
    await db.appError.create({ data: { source: "teste", message, correlationId: `ref-${message}` } });
    await setErrorIssue(pc, { source: "teste", message, status: "RESOLVED", ownerName: "Ana" });
    const report = await db.feedbackReport.create({ data: { organizationId: office.org.id, kind: "PROBLEM", status: "RESOLVED", resolvedAt: new Date(), description: "quebrou", pageUrl: "/x", errorRef: `ref-${message}` } });
    const id = errorFingerprint("teste", message);
    expect((await errorIssues(pc)).get(id)?.status).toBe("RESOLVED");
    await new Promise((r) => setTimeout(r, 20));
    await db.appError.create({ data: { source: "teste", message } });
    const issue = (await errorIssues(pc)).get(id)!;
    expect([issue.status, issue.ownerName, Boolean(issue.reopenedAt)]).toEqual(["OPEN", "Ana", true]);
    expect((await db.feedbackReport.findUniqueOrThrow({ where: { id: report.id } })).status).toBe("OPEN");
  });

  it("aprovar exige plano de volta; recusar não", async () => {
    const make = () => db.changeProposal.create({ data: { title: "Mudança de teste", summary: "resumo da mudança", area: "Admin" } });
    const a = await make();
    await expect(decideProposal(pc, a.id, "APPROVED")).rejects.toBeInstanceOf(ValidationError);
    await decideProposal(pc, a.id, "APPROVED", null, "desligar o interruptor");
    expect((await db.changeProposal.findUniqueOrThrow({ where: { id: a.id } })).rollbackPlan).toBe("desligar o interruptor");
    await decideProposal(pc, (await make()).id, "REJECTED");
  });

  it("linha do tempo, retenção e número fora do normal", async () => {
    const rows = await listPlatformAudit(pc, { userEmail: office.owner.email });
    expect(rows.every((r) => r.userEmail === office.owner.email)).toBe(true);
    const cohorts = await retentionCohorts(pc);
    expect(cohorts).toHaveLength(6);
    expect(cohorts[5]!.size).toBeGreaterThan(0);
    expect(cohorts[5]!.kept.slice(1).every((v) => v === null)).toBe(true);
    expect([unusual(12, 3), unusual(1, 10), unusual(4, 1), unusual(0, 2)]).toEqual(["alta", "queda", null, null]);
    await expect(anomalies(pc)).resolves.toBeInstanceOf(Array);
  });
});
