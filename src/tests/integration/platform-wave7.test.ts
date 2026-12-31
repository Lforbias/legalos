import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { duplicateGroups } from "@/lib/admin/duplicates";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import type { ComCtx } from "@/server/services/comercial.service";
import { createGiftCode, previewGiftCode } from "@/server/services/gift-code.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { ackAlert, addKnownIssue, certificateDiary, duplicateProspects, fadingMembers, listKnownIssues, mergeProspects, payerHabits, postResults, removeKnownIssue } from "@/server/services/platform-wave7.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { META, makeOrgWithOwner, makeUser } from "./helpers";

describe("admin: sétima onda", () => {
  let office: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let pc: PlatformCtx;
  let cx: ComCtx;

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    office = await makeOrgWithOwner("w7");
    const admin = await makeUser("w7-admin");
    const e = await startEnrollment(admin.id, admin.email);
    await confirmEnrollment(admin.id, totpCode(e.secret, totpStep()), META);
    await db.platformAdmin.create({ data: { userId: admin.id } });
    pc = { userId: admin.id, meta: META };
    cx = { userId: admin.id, role: "GERENTE", isPlatformAdmin: true, meta: META };
  });

  it("acha repetidos e junta levando o histórico", async () => {
    expect(duplicateGroups([{ id: "1", name: "Silva Advogados", phone: null }, { id: "2", name: "SILVA advocacia", phone: null }, { id: "3", name: "Outro", phone: "(11) 99999-0000" }])).toHaveLength(1);
    const tag = `w7x${Date.now()}`;
    const keep = await db.comProspect.create({ data: { name: `${tag} Advogados` } });
    const drop = await db.comProspect.create({ data: { name: `${tag} Advocacia`, email: "a@example.test" } });
    await db.comActivity.create({ data: { prospectId: drop.id, kind: "NOTA", summary: "x" } });
    expect((await duplicateProspects(cx)).some((g) => g.some((r) => r.id === drop.id))).toBe(true);
    await expect(mergeProspects({ ...cx, role: "VENDEDOR" }, keep.id, drop.id)).rejects.toBeInstanceOf(ForbiddenError);
    await mergeProspects(cx, keep.id, drop.id);
    const after = await db.comProspect.findUniqueOrThrow({ where: { id: keep.id }, include: { activities: true } });
    expect(after.email).toBe("a@example.test");
    expect(after.activities).toHaveLength(1);
    expect((await db.comProspect.findUniqueOrThrow({ where: { id: drop.id } })).deletedAt).not.toBeNull();
    await db.comProspect.deleteMany({ where: { id: { in: [keep.id, drop.id] } } });
  });

  it("código de primeira compra recusa quem já pagou", async () => {
    const { code } = await createGiftCode(pc, { label: "w7 primeira", benefitType: "TRIAL_EXTENSION", accessDays: 7, usageLimit: 5, stackable: false, newOnly: true });
    await previewGiftCode(office.owner.id, code);
    await db.billingInvoice.create({ data: { organizationId: office.org.id, providerPaymentId: `w7-${Date.now()}`, status: "RECEIVED", valueCents: 100, dueDate: new Date(), paidAt: new Date() } });
    await expect(previewGiftCode(office.owner.id, code)).rejects.toBeInstanceOf(ValidationError);
  });

  it("problema conhecido, alerta visto e consultas das telas", async () => {
    await addKnownIssue(pc, "Envio de e-mail lento", "Aguarde alguns minutos");
    const item = (await listKnownIssues()).find((i) => i.title === "Envio de e-mail lento")!;
    await removeKnownIssue(pc, item.id);
    await db.opsAlert.upsert({ where: { key: "w7:x" }, create: { key: "w7:x", label: "x" }, update: { ackedAt: null } });
    await ackAlert(pc, "w7:x");
    expect((await db.opsAlert.findUniqueOrThrow({ where: { key: "w7:x" } })).ackedAt).not.toBeNull();
    await db.opsAlert.delete({ where: { key: "w7:x" } });
    await certificateDiary(pc);
    expect((await payerHabits(pc)).paid.offices).toBeGreaterThanOrEqual(0);
    await fadingMembers(pc);
    await postResults(pc);
  });
});
