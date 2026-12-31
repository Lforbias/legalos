import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { matchQuestion, moderationSignals } from "@/lib/admin/wave11";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { createProposal } from "@/server/services/approvals.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { agentFleet, answerQuestion, applyDuePrices, billingPauses, isTrustedMember, lastCustomerPath, oddRoutines, runCustomerPath, saveProposalPreview, schedulePrice, setBillingPause, setRing, setRingVersion, setTrust } from "@/server/services/platform-wave11.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: décima primeira onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w11");
    const admin = await makeUser("w11-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("antes e depois, perguntas e moderação", async () => {
    const p = await createProposal({ title: "Trocar cor w11", summary: "Só a cor do botão", area: "admin" });
    await expect(saveProposalPreview(pc, p.id, { previewUrl: "javascript:alert(1)", beforeNote: "", afterNote: "" })).rejects.toBeInstanceOf(ValidationError);
    await saveProposalPreview(pc, p.id, { previewUrl: "https://exemplo.com.br", beforeNote: "azul", afterNote: "verde" });
    expect(matchQuestion("Quantos escritórios estão pagando?")?.key).toBe("pagando");
    expect((await answerQuestion(pc, "quantos usuários?"))!.text).toMatch(/usuários ativos/);
    expect(await answerQuestion(pc, "Maria")).toBeNull();
    expect(moderationSignals("veja http://x.com e ligue (11) 98888-7777")).toEqual(["tem link", "dado de contato"]);
    await oddRoutines(pc);
  });

  it("caminho do cliente guarda o resultado", async () => {
    const r = await runCustomerPath("http://exemplo.test", (async (u: URL) => new Response(null, { status: u.pathname === "/login" ? 500 : 200 })) as typeof fetch);
    expect(r!.results.filter((x) => !x.ok).map((x) => x.path)).toEqual(["/login"]);
    expect((await lastCustomerPath())!.at).toBe(r!.at);
    await db.adminSetting.deleteMany({ where: { key: "path:last" } });
  });

  it("ondas, exames, confiança, preço e pausa", async () => {
    const rt = await db.boxLabRuntime.create({ data: { organizationId: office.org.id, installationId: crypto.randomUUID(), label: "PC w11", sessionState: "closed", agentVersion: "2.0.0", checks: [{ id: "disco", ok: false }] } });
    await setRing(pc, rt.id, "teste");
    await setRingVersion(pc, "teste", "2.1");
    expect((await agentFleet(pc)).rows.find((r) => r.id === rt.id)).toMatchObject({ old: true, ring: "teste", checked: 1 });
    await setRingVersion(pc, "teste", "");
    await db.boxLabRuntime.delete({ where: { id: rt.id } });
    expect(await isTrustedMember(crypto.randomUUID())).toBe(false);
    await setTrust(pc, true);
    expect(await isTrustedMember(crypto.randomUUID())).toBe(false);
    await setTrust(pc, false);
    const plan = await db.plan.create({ data: { key: `w11-${Date.now()}`, name: "Interno w11", features: [], priceCents: 1000 } });
    await schedulePrice(pc, plan.key, 2000, "2027-06-01");
    await applyDuePrices(new Date("2027-05-31T12:00:00Z"));
    expect((await db.plan.findUniqueOrThrow({ where: { id: plan.id } })).priceCents).toBe(1000);
    await applyDuePrices(new Date("2027-06-01T12:00:00Z"));
    expect((await db.plan.findUniqueOrThrow({ where: { id: plan.id } })).priceCents).toBe(2000);
    await db.plan.delete({ where: { id: plan.id } });
    const sub = await db.subscription.findUnique({ where: { organizationId: office.org.id } });
    if (sub) {
      await setBillingPause(pc, office.org.id, "2099-01-01", "recesso");
      expect((await billingPauses(pc)).paused.some((x) => x.organizationId === office.org.id)).toBe(true);
      await setBillingPause(pc, office.org.id, null, "");
    }
  });
});
