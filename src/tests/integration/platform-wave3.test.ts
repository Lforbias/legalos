import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { listProposals } from "@/server/services/approvals.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { blockEmail, csv, exportAudit, exportOffices, proposalFromReport, setOfficeTags, snoozeProposal } from "@/server/services/platform-tools.service";
import { listOrganizations, type PlatformCtx } from "@/server/services/platform.service";
import { assertEmailAllowed } from "@/server/services/signup-guard";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: terceira onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w3");
    const admin = await makeUser("w3-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("etiqueta filtra a lista e sai na planilha; fórmula não é executada", async () => {
    const tag = `vip-${Date.now() % 100000}`;
    await setOfficeTags(pc, office.org.id, ` ${tag}, piloto, ${tag} `);
    const r = await listOrganizations(pc, { tag });
    expect(r.items.map((o) => [o.id, o.adminTags])).toEqual([[office.org.id, [tag, "piloto"]]]);
    expect(await exportOffices(pc)).toContain(tag);
    expect(csv([["=1+1", 'a"b']])).toContain(`"'=1+1";"a""b"`);
    await expect(exportOffices({ userId: office.owner.id, meta: META })).rejects.toBeInstanceOf(ForbiddenError);
    const today = new Date().toISOString().slice(0, 10);
    expect(await exportAudit(pc, "2020-01-01", today)).toContain("platform.org_tags");
    await expect(exportAudit(pc, today, "2020-01-01")).rejects.toBeInstanceOf(ValidationError);
  });

  it("bloqueia e-mail descartável e domínio bloqueado, sem deixar fechar domínio geral", async () => {
    await expect(assertEmailAllowed("x@yopmail.com")).rejects.toBeInstanceOf(ValidationError);
    const domain = `abuso${Date.now()}.com`;
    await expect(assertEmailAllowed(`x@${domain}`)).resolves.toBeUndefined();
    await blockEmail(pc, `@${domain}`, "teste");
    await expect(assertEmailAllowed(`X@${domain}`)).rejects.toBeInstanceOf(ValidationError);
    await expect(blockEmail(pc, "gmail.com", "")).rejects.toBeInstanceOf(ValidationError);
  });

  it("reporte vira proposta uma vez; adiada some da fila e volta", async () => {
    const report = await db.feedbackReport.create({ data: { organizationId: office.org.id, kind: "SUGGESTION", description: "queria um botão novo", pageUrl: "/x" } });
    await proposalFromReport(pc, report.id);
    await expect(proposalFromReport(pc, report.id)).rejects.toBeInstanceOf(ValidationError);
    const p = await db.changeProposal.findFirstOrThrow({ where: { summary: { contains: `Reporte ${report.id.slice(0, 8)}` } } });
    await expect(snoozeProposal(pc, p.id, "2020-01-01")).rejects.toBeInstanceOf(ValidationError);
    await snoozeProposal(pc, p.id, "2099-01-01");
    let list = await listProposals(pc);
    expect([list.pending.some((x) => x.id === p.id), list.snoozed.some((x) => x.id === p.id)]).toEqual([false, true]);
    await snoozeProposal(pc, p.id, null);
    list = await listProposals(pc);
    expect(list.pending.some((x) => x.id === p.id)).toBe(true);
  });
});
