import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { blameBySource, dealForecast, isRiskyChange, weeklyCohorts } from "@/lib/admin/insights";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { createProposal, decideProposal } from "@/server/services/approvals.service";
import type { ComCtx } from "@/server/services/comercial.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { addObjection, agingPosts, bringTrialsToFunnel, countTrialsOutOfFunnel, forecastByDeals, listObjections, payingByPlan, priceHistory, topicsFromQuestions } from "@/server/services/platform-wave6.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: sexta onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;
  let cx: ComCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w6");
    const admin = await makeUser("w6-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
    cx = { userId: admin.id, role: "GERENTE", isPlatformAdmin: true, meta: META };
  });

  it("contas: turmas, previsão, culpa e risco", () => {
    const now = new Date("2027-03-31T12:00:00Z");
    const week = weeklyCohorts([{ createdAt: new Date("2027-03-02T12:00:00Z"), reachedAt: new Date("2027-03-04T12:00:00Z") }, { createdAt: new Date("2027-03-03T12:00:00Z"), reachedAt: new Date("2027-03-20T12:00:00Z") }], now);
    expect(week).toMatchObject([{ total: 2, reached: 1, pct: 50, open: false }]);
    expect(dealForecast([{ expectedCloseAt: new Date("2027-04-10"), expectedMonthlyCents: 1000, probability: 50 }, { expectedCloseAt: null, expectedMonthlyCents: 1, probability: 1 }])).toEqual({ months: [{ month: "2027-04", count: 1, fullCents: 1000, weightedCents: 500 }], undated: 1 });
    const rows = ["a", "b", "c"].map((organization) => ({ source: "DJEN", organization, enabled: true, lastStatus: organization === "c" ? "OK" : "ERROR" }));
    expect(blameBySource(rows)[0]!.verdict).toContain("fornecedor");
    expect(isRiskyChange({ area: "admin", title: "Mudar cobrança", summary: "x" })).toBe(true);
    expect(isRiskyChange({ area: "admin", title: "Mudar cor", summary: "botão" })).toBe(false);
  });

  it("proposta de risco só é aprovada com a conferência", async () => {
    const p = await createProposal({ title: "Trocar a senha padrão", summary: "Mexe no acesso das contas", area: "admin" });
    await expect(decideProposal(pc, p.id, "APPROVED", null, "voltar a versão anterior")).rejects.toBeInstanceOf(ValidationError);
    await decideProposal(pc, p.id, "APPROVED", null, "voltar a versão anterior", true);
    expect((await db.changeProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("APPROVED");
  });

  it("leva o teste para o funil uma vez só e guarda objeções", async () => {
    const plan = await db.plan.findFirstOrThrow();
    await db.subscription.upsert({ where: { organizationId: office.org.id }, create: { organizationId: office.org.id, planId: plan.id, status: "TRIALING", trialEndsAt: new Date(Date.now() + 5 * 86_400_000) }, update: { status: "TRIALING", trialEndsAt: new Date(Date.now() + 5 * 86_400_000) } });
    expect(await countTrialsOutOfFunnel(cx)).toBeGreaterThan(0);
    expect(await bringTrialsToFunnel(cx)).toBeGreaterThan(0);
    expect(await bringTrialsToFunnel(cx)).toBe(0);
    expect(await db.comProspect.count({ where: { tags: { has: `org:${office.org.id}` } } })).toBe(1);
    await expect(bringTrialsToFunnel({ ...cx, role: "VENDEDOR" })).rejects.toBeInstanceOf(ForbiddenError);
    await addObjection(cx, "Está caro", "Compare com uma hora de advogado");
    expect((await listObjections()).some((o) => o.objection === "Está caro")).toBe(true);
    await db.comProspect.deleteMany({ where: { tags: { has: `org:${office.org.id}` } } });
    await db.comObjection.deleteMany();
  });

  it("as consultas das telas rodam", async () => {
    await forecastByDeals();
    await priceHistory(pc);
    await payingByPlan(pc);
    expect(Array.isArray(await agingPosts(pc))).toBe(true);
    expect(Array.isArray(await topicsFromQuestions(pc))).toBe(true);
  });
});
