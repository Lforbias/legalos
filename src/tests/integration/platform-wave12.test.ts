import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { roleAllows } from "@/lib/admin/wave12";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { affectedByError, assertRole, auditArchive, createSample, fillDemoOffice, hasSample, listTeam, newsletterStats, removeSample, runNudges, seenTourStep, setNudges, setRole, tourFinished, tourFunnel } from "@/server/services/platform-wave12.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: décima segunda onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;
  const admin2 = async (tag: string) => {
    const u = await makeUser(tag);
    const e = await startEnrollment(u.id, u.email);
    await confirmEnrollment(u.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: u.id } });
    return { userId: u.id, meta: META };
  };

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w12");
    pc = await admin2("w12-admin");
  });

  it("papéis limitam quem não é dono", async () => {
    const other = await admin2("w12-leitura");
    await setRole(pc, other.userId, "leitura");
    await expect(assertRole(other, "dinheiro")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setRole(other, pc.userId, "leitura")).rejects.toBeInstanceOf(ForbiddenError);
    expect(roleAllows("suporte", "contas")).toBe(true);
    expect(roleAllows("suporte", "dinheiro")).toBe(false);
    expect((await listTeam(pc)).me).toBe("dono");
  });

  it("exemplo, demonstração e passeio", async () => {
    await createSample(office.org.id);
    expect(await hasSample(office.org.id)).toBe(true);
    await removeSample(office.org.id);
    expect(await db.client.count({ where: { organizationId: office.org.id, deletedAt: null } })).toBe(0);
    await expect(fillDemoOffice(pc, office.org.id)).rejects.toBeInstanceOf(ValidationError);
    await seenTourStep(pc.userId, 3);
    await seenTourStep(pc.userId, 3);
    await seenTourStep(pc.userId, 99);
    expect(await tourFinished(pc.userId)).toBe(true);
    expect((await tourFunnel(pc))[3]!.seen).toBeGreaterThan(0);
  });

  it("e-mails de começo: só depois de ligar, uma vez cada", async () => {
    const sent: string[] = [];
    const send = (async (m: { to: string }) => { sent.push(m.to); return true; }) as never;
    await db.adminSetting.deleteMany({ where: { key: "nudges" } });
    expect(await runNudges(new Date(), send)).toBe(0);
    await setNudges(pc, true, new Date(Date.now() - 3_600_000));
    const fresh = await makeOrgWithOwner("w12-novo");
    const later = new Date(Date.now() + 2 * 86_400_000);
    await runNudges(later, send);
    expect(sent).toContain(fresh.owner.email);
    const again = sent.length;
    await runNudges(later, send);
    expect(sent.length).toBe(again);
    await setNudges(pc, false);
  });

  it("arquivo do mês, newsletter e erros", async () => {
    const month = new Date().toISOString().slice(0, 7);
    expect(gunzipSync(await auditArchive(pc, month)).toString()).toContain("platform.");
    await expect(auditArchive(pc, "2026-13")).rejects.toBeInstanceOf(ValidationError);
    expect((await newsletterStats(pc)).active).toBeGreaterThanOrEqual(0);
    await affectedByError(pc);
  });
});
