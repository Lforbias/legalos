import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const sent: string[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({ ...(await load<typeof import("@/lib/mail/mailer")>()), sendMailSafe: async (m: { to: string }) => { sent.push(m.to); return { delivered: true }; } }));
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { warnIfNewDevice } from "@/server/services/new-device";
import { accessReview, confirmAccessReview, openAlerts, saveRunbook, searchEverything, setMaintenance, signupAnswers, tally, todayRuns, votePost, postVotes } from "@/server/services/platform-ops.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: quarta onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w4");
    const admin = await makeUser("w4-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("busca acha escritório e pessoa, só para o dono", async () => {
    expect((await searchEverything(pc, office.org.name)).offices.map((o) => o.id)).toContain(office.org.id);
    expect((await searchEverything(pc, office.owner.email)).users.map((u) => u.id)).toEqual([office.owner.id]);
    expect((await searchEverything(pc, "a")).users).toEqual([]);
    await expect(searchEverything({ userId: office.owner.id, meta: META }, "w4")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("aparelho novo avisa; o mesmo navegador atualizado não", async () => {
    const make = (userAgent: string) => db.session.create({ data: { userId: office.owner.id, tokenHash: `w4-${Math.random()}`, expiresAt: new Date(Date.now() + 1000), userAgent } });
    const first = await make("Mac OS Chrome/120.0");
    expect(await warnIfNewDevice(office.owner.id, first.id, first.userAgent, "1.1.1.1")).toBe(false);
    const updated = await make("Mac OS Chrome/131.2");
    expect(await warnIfNewDevice(office.owner.id, updated.id, updated.userAgent, null)).toBe(false);
    sent.length = 0; // o preparo (MFA) também manda e-mail
    const phone = await make("iPhone Safari/17");
    expect(await warnIfNewDevice(office.owner.id, phone.id, phone.userAgent, null)).toBe(true);
    expect(sent).toEqual([office.owner.email]);
  });

  it("alerta guarda o passo a passo, pausa, revisão de acesso e votos", async () => {
    await db.opsAlert.upsert({ where: { key: "w4tipo:x" }, create: { key: "w4tipo:x", label: "Algo parou" }, update: {} });
    await saveRunbook(pc, "w4tipo", "1. olhar o log");
    expect((await openAlerts(pc)).alerts.find((a) => a.key === "w4tipo:x")?.steps).toBe("1. olhar o log");
    await setMaintenance(pc, 2);
    expect((await openAlerts(pc)).pausedUntil).not.toBeNull();
    await setMaintenance(pc, 0);
    expect((await openAlerts(pc)).pausedUntil).toBeNull();
    await expect(setMaintenance(pc, 99)).rejects.toBeInstanceOf(ValidationError);
    await db.opsAlert.delete({ where: { key: "w4tipo:x" } });
    await confirmAccessReview(pc);
    expect((await accessReview(pc)).due).toBe(false);
    const slug = `post-${Date.now()}`;
    await votePost(slug, true);
    await votePost(slug, false);
    await votePost(slug, false);
    expect((await postVotes(pc)).find((v) => v.slug === slug)).toMatchObject({ yes: 1, no: 2 });
    expect((await todayRuns(pc)).length).toBeGreaterThan(5);
    expect((await signupAnswers(pc)).total).toBeGreaterThanOrEqual(0);
    expect(tally(["b", "a", "b", ""])).toEqual([{ label: "b", count: 2 }, { label: "a", count: 1 }]);
  });
});
