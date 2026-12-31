import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { suggestTriage, suspiciousRedemptions } from "@/lib/admin/wave10";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { sunsetHeaders } from "@/server/services/api-guard";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { addDemoSlot, assertGiftPolicy, assertRecentConfirm, bookDemo, checklistText, confirmIdentity, importOverview, listDemoSlots, planGroups, runAuditStream, saveAuditStream, saveChecklistText, saveGiftPolicy, setSunset, suspiciousCodes, sunsetCallers } from "@/server/services/platform-wave10.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: décima onda", () => {
  let pc: PlatformCtx;
  let secret: string;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    await makeOrgWithOwner("w10");
    const admin = await makeUser("w10-admin");
    const e = await startEnrollment(admin.id, admin.email);
    secret = e.secret;
    await confirmEnrollment(admin.id, totpCode(secret, totpStep() - 1), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
  });

  it("ação sensível só depois do código", async () => {
    await expect(assertRecentConfirm(pc)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmIdentity(pc, "000000")).rejects.toBeInstanceOf(ValidationError);
    await confirmIdentity(pc, totpCode(secret, totpStep()));
    await expect(assertRecentConfirm(pc)).resolves.toBeUndefined();
  });

  it("triagem, resgates suspeitos, roteiro e regra de código", async () => {
    expect(suggestTriage("Não consigo pagar o boleto")).toEqual({ area: "Financeiro", urgent: true });
    expect(suspiciousRedemptions([{ campaign: "c", email: "a.na@gmail.com" }, { campaign: "c", email: "ana+1@gmail.com" }])).toHaveLength(1);
    expect(suspiciousRedemptions([{ campaign: "c", email: "a@gmail.com" }, { campaign: "c", email: "b@gmail.com" }])).toHaveLength(0);
    await suspiciousCodes(pc);
    await expect(saveChecklistText(pc, "client", { title: "x", detail: "", href: "https://outro.com" })).rejects.toBeInstanceOf(ValidationError);
    await saveChecklistText(pc, "client", { title: "Novo título", detail: "", href: "/clientes/novo" });
    expect((await checklistText()).client).toEqual({ title: "Novo título", href: "/clientes/novo" });
    await saveChecklistText(pc, "client", { title: "", detail: "", href: "" });
    await saveGiftPolicy(pc, { maxUses: 5, requireEnd: true });
    await expect(assertGiftPolicy({ usageLimit: 6, expiresAt: new Date() })).rejects.toThrow(/teto/);
    await expect(assertGiftPolicy({ usageLimit: 1 })).rejects.toThrow(/data final/);
    await saveGiftPolicy(pc, { maxUses: null, requireEnd: false });
    await importOverview(pc);
    expect((await planGroups(pc)).length).toBeGreaterThan(0);
  });

  it("aviso de saída da API", async () => {
    await setSunset(pc, "/api/v1/notices", "2027-03-01");
    expect((await sunsetHeaders("/api/v1/notices/1")).Deprecation).toBe("true");
    expect(await sunsetHeaders("/api/v1/me")).toEqual({});
    expect((await sunsetCallers(pc))[0]!.prefix).toBe("/api/v1/notices");
    await setSunset(pc, "/api/v1/notices", null);
  });

  it("cópia da auditoria só avança quando o destino confirma", async () => {
    await confirmIdentity(pc, totpCode(secret, totpStep() + 1));
    await expect(saveAuditStream(pc, "ftp://exemplo.com.br/x")).rejects.toBeInstanceOf(ValidationError);
    expect((await saveAuditStream(pc, "https://exemplo.com.br/auditoria")).secret).toMatch(/^whsec_/);
    await db.auditStream.update({ where: { id: "default" }, data: { sentAt: new Date(Date.now() - 3_600_000) } });
    const later = new Date(Date.now() + 120_000);
    expect(await runAuditStream(async () => ({ ok: false, status: 500, error: "fora" }), later)).toBe(0);
    let sent = "";
    expect(await runAuditStream(async (_u, body) => { sent = body; return { ok: true, status: 200, error: null }; }, later)).toBeGreaterThan(0);
    expect(sent).not.toContain("ipAddress");
    await saveAuditStream(pc, "");
  });

  it("um horário só pode ser marcado uma vez", async () => {
    const local = new Date(Date.now() + 30 * 86_400_000 + Math.floor(Math.random() * 1e8)).toISOString().slice(0, 16);
    await addDemoSlot(local);
    const slot = (await listDemoSlots(false)).find((s) => s.startsAt.getTime() === new Date(`${local}:00-03:00`).getTime())!;
    await bookDemo(slot.id, { name: "Ana", office: "Escritório w10", phone: "(11) 98888-7777" });
    await expect(bookDemo(slot.id, { name: "Bia", office: "Outro", phone: "11977776666" })).rejects.toBeInstanceOf(NotFoundError);
    const booked = await db.demoSlot.findUniqueOrThrow({ where: { id: slot.id } });
    await db.comProspect.delete({ where: { id: booked.prospectId! } });
    await db.demoSlot.delete({ where: { id: slot.id } });
  });
});
