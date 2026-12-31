import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fittingPlan } from "@/lib/admin/sales";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { cleanPath, logApiCall } from "@/server/services/api-call-log";
import { createProposal, decideProposal, listApprovedProposals } from "@/server/services/approvals.service";
import type { ComCtx } from "@/server/services/comercial.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { addIdea, addNote, agentInstalls, applyFollowUp, blockedRobots, changesBeforeAfter, expiringCertificates, listIdeas, listNotes, markOabChecked, oabToCheck, recentApiCalls, removeIdea, removeNote, retireInstall } from "@/server/services/platform-wave8.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: oitava onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;
  let cx: ComCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w8");
    const admin = await makeUser("w8-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
    cx = { userId: admin.id, role: "GERENTE", isPlatformAdmin: true, meta: META };
  });

  it("plano que serve, caminho sem identificadores e chamadas registradas", async () => {
    const plans = [{ maxUsers: 3, priceCents: 100 }, { maxUsers: null, priceCents: 500 }, { maxUsers: 10, priceCents: null }];
    expect(fittingPlan(plans, 2)?.priceCents).toBe(100);
    expect(fittingPlan(plans, 8)?.priceCents).toBe(500);
    expect(fittingPlan(plans, 0)).toBeNull();
    expect(cleanPath("/api/v1/clients/3f2b8c1a-1234-4abc-9def-0123456789ab")).toBe("/api/v1/clients/:id");
    await logApiCall(office.org.id, "GET", "https://x.test/api/v1/me?token=abc", 200);
    const call = (await recentApiCalls(pc)).find((c) => c.organizationId === office.org.id)!;
    expect(call).toMatchObject({ path: "/api/v1/me", status: 200 });
  });

  it("anotação, pauta, OAB e aposentar instalação", async () => {
    await addNote(pc, "2027-01-02", "Mudamos o preço");
    await removeNote(pc, (await listNotes(pc)).find((n) => n.text === "Mudamos o preço")!.id);
    await expect(addNote(pc, "ontem", "x")).rejects.toBeInstanceOf(ValidationError);
    await addIdea(pc, "Prazos no recesso", "2027-02-01");
    await removeIdea(pc, (await listIdeas(pc)).find((i) => i.title === "Prazos no recesso")!.id);
    await db.welcomeOnboarding.create({ data: { userId: office.owner.id, data: { oabNumber: "12345", oabUf: "SP" } } });
    expect((await oabToCheck(pc)).some((o) => o.userId === office.owner.id)).toBe(true);
    await markOabChecked(pc, office.owner.id);
    expect((await oabToCheck(pc)).some((o) => o.userId === office.owner.id)).toBe(false);
    const runtime = await db.boxLabRuntime.create({ data: { organizationId: office.org.id, installationId: crypto.randomUUID(), label: "PC w8", sessionState: "closed" } });
    expect((await agentInstalls(pc)).some((i) => i.id === runtime.id)).toBe(true);
    await retireInstall(pc, runtime.id);
    expect(await db.boxLabRuntime.findUnique({ where: { id: runtime.id } })).toBeNull();
    await expiringCertificates(pc);
    await blockedRobots(pc);
    await changesBeforeAfter(pc);
  });

  it("hora marcada segura a proposta e o roteiro marca o retorno", async () => {
    const p = await createProposal({ title: "Trocar cor w8", summary: "Só a cor do botão", area: "admin" });
    await decideProposal(pc, p.id, "APPROVED", null, "voltar a cor anterior", false, new Date(Date.now() + 86_400_000));
    expect((await listApprovedProposals()).map((x) => x.id)).not.toContain(p.id);
    await db.changeProposal.update({ where: { id: p.id }, data: { publishAfter: new Date(Date.now() - 1000) } });
    expect((await listApprovedProposals()).map((x) => x.id)).toContain(p.id);
    const prospect = await db.comProspect.create({ data: { name: `w8 ${Date.now()}`, stage: "PROPOSTA" } });
    await applyFollowUp(cx, prospect.id);
    expect((await db.comProspect.findUniqueOrThrow({ where: { id: prospect.id } })).nextActionAt).not.toBeNull();
    await db.comProspect.delete({ where: { id: prospect.id } });
  });
});
