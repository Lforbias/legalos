import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { createProposal, listProposals } from "@/server/services/approvals.service";
import { createGiftCode, createGiftCodeBatch, previewGiftCode } from "@/server/services/gift-code.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { backToQueue, byPriority, campaignResults, dueReviews, listSavedViews, requestChange, reviewProposal, saveView, setScore, tagFiltered } from "@/server/services/platform-wave5.service";
import { listOrganizations, type PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: quinta onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w5");
    const admin = await makeUser("w5-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("salva lista, filtra por equipe e etiqueta em lote", async () => {
    await db.welcomeOnboarding.create({ data: { userId: office.owner.id, completedOrganizationId: office.org.id, data: { teamSize: "6_15" } } });
    const q = office.org.name;
    expect((await listOrganizations(pc, { q, team: "6_15" })).items.map((o) => o.id)).toEqual([office.org.id]);
    expect((await listOrganizations(pc, { q, team: "SOLO" })).items).toEqual([]);
    await saveView(pc, "Grandes", "equipe=6_15&lixo=1&q=");
    expect((await listSavedViews(pc)).find((v) => v.name === "Grandes")?.query).toBe("equipe=6_15");
    await expect(saveView(pc, "Vazia", "lixo=1")).rejects.toBeInstanceOf(ValidationError);
    expect(await tagFiltered(pc, { q }, "piloto")).toBe(1);
    expect(await tagFiltered(pc, { q }, "Piloto")).toBe(0);
    await expect(tagFiltered(pc, {}, "todos")).rejects.toBeInstanceOf(ValidationError);
  });

  it("ajuste tira da fila, nota ordena e a conferência pede resultado", async () => {
    const p = await createProposal({ title: "Mudar tela w5", summary: "Trocar o texto do botão", area: "admin" });
    await setScore(pc, p.id, 3, 1);
    await requestChange(pc, p.id, "Explique melhor");
    let lists = await listProposals(pc);
    expect(lists.pending.map((x) => x.id)).not.toContain(p.id);
    expect(lists.adjusting.map((x) => x.id)).toContain(p.id);
    await backToQueue(pc, p.id);
    lists = await listProposals(pc);
    expect(lists.pending.map((x) => x.id)).toContain(p.id);
    expect(byPriority([{ impact: null, effort: null }, { impact: 1, effort: 3 }, { impact: 3, effort: 1 }]).map((x) => x.impact)).toEqual([3, 1, null]);
    await db.changeProposal.update({ where: { id: p.id }, data: { status: "DONE", doneAt: new Date(Date.now() - 8 * 86_400_000) } });
    expect((await dueReviews(pc)).map((x) => x.id)).toContain(p.id);
    await reviewProposal(pc, p.id, "Funcionou");
    expect((await dueReviews(pc)).map((x) => x.id)).not.toContain(p.id);
  });

  it("código de um e-mail só, lote e resultado por campanha", async () => {
    const base = { label: `Campanha w5 ${Date.now()}`, benefitType: "TRIAL_EXTENSION" as const, accessDays: 7, usageLimit: 5, stackable: false };
    const { code } = await createGiftCode(pc, { ...base, onlyEmail: office.owner.email.toUpperCase() });
    expect((await previewGiftCode(office.owner.id, code)).label).toBe(base.label);
    const other = await makeUser("w5-other");
    await expect(previewGiftCode(other.id, code)).rejects.toBeInstanceOf(ValidationError);
    const codes = await createGiftCodeBatch(pc, base, 3);
    expect(new Set(codes).size).toBe(3);
    await expect(createGiftCodeBatch(pc, base, 500)).rejects.toBeInstanceOf(ValidationError);
    expect((await campaignResults(pc)).find((c) => c.label === base.label)).toEqual({ label: base.label, codes: 4, used: 0, paying: 0 });
  });
});
