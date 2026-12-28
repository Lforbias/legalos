import { beforeAll, describe, expect, it, vi } from "vitest";
// Produção real: com o módulo judicial retirado, `can("certificates:*")` nega tudo. O selo ICP tem de funcionar mesmo assim.
vi.unmock("@/lib/box-retirement");
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { can } from "@/server/context";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { canAdminSeal, getSealSettings, removeSealCertificate, saveSealSettings, testSealSettings, uploadSealCertificate } from "@/server/services/signature-legalos.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, addMember, makeOrgWithOwner } from "./helpers";

const PASS = "senha-a1";

describe("Selo ICP: envio do certificado A1 pela tela de Assinaturas (com a política real do Box)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  const oldCert = process.env.CERT_ENCRYPTION_KEY;
  const oldMfa = process.env.MFA_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("seal-up-a");
    B = await makeOrgWithOwner("seal-up-b");
    lawyer = await addMember(A.org.id, "LAWYER", "seal-up-adv");
    return () => {
      if (oldCert === undefined) delete process.env.CERT_ENCRYPTION_KEY; else process.env.CERT_ENCRYPTION_KEY = oldCert;
      if (oldMfa === undefined) delete process.env.MFA_ENCRYPTION_KEY; else process.env.MFA_ENCRYPTION_KEY = oldMfa;
    };
  });

  const pfx = (cn = "TSB ADVOCACIA:12345678000199") => makeTestPfx({ password: PASS, cn });
  const enableMfa = async (userId: string) => {
    const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
    const s = await startEnrollment(u.id, u.email);
    await confirmEnrollment(u.id, totpCode(s.secret, totpStep()), META);
  };

  it("o filtro geral nega certificates:*, mas o titular administra o selo; perfil sem a permissão não", () => {
    expect(can(A.ctx, "certificates:manage")).toBe(false); // política real do Box retirado
    expect(canAdminSeal(A.ctx)).toBe(true);
    expect(canAdminSeal(lawyer.ctx)).toBe(false);
  });

  it("envia o A1: exige 2 etapas, valida senha/arquivo, guarda cifrado, audita; depois escolhe, testa e remove", async () => {
    await expect(uploadSealCertificate(lawyer.ctx, { file: pfx(), password: PASS, label: "A1" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(uploadSealCertificate(A.ctx, { file: pfx(), password: PASS, label: "A1" })).rejects.toThrow(/duas etapas/); // sem MFA

    await enableMfa(A.ctx.userId);
    await expect(uploadSealCertificate(A.ctx, { file: pfx(), password: "errada", label: "A1" })).rejects.toThrow(/Confira a senha/);
    await expect(uploadSealCertificate(A.ctx, { file: Buffer.from("não é pfx"), password: PASS, label: "A1" })).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadSealCertificate(A.ctx, { file: pfx(), password: PASS, label: "  " })).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadSealCertificate(A.ctx, { file: Buffer.alloc(101 * 1024, 1), password: PASS, label: "A1" })).rejects.toThrow(/100 KB/);

    const same = pfx();
    const up = await uploadSealCertificate(A.ctx, { file: same, password: PASS, label: "A1 do escritório" });
    const row = await db.certificate.findUniqueOrThrow({ where: { id: up.id } });
    expect(row).toMatchObject({ organizationId: A.org.id, label: "A1 do escritório", consultationOnly: true, ownerUserId: A.ctx.userId });
    expect(row.pfxEnc).not.toBe("");
    expect(row.pfxEnc).not.toContain(PASS);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "certificate.upload", resourceId: up.id } })).toBe(1);
    await expect(uploadSealCertificate(A.ctx, { file: same, password: PASS, label: "de novo" })).rejects.toBeInstanceOf(ConflictError); // mesmo certificado

    const view = await getSealSettings(A.ctx);
    expect(view.certificates.map((c) => c.id)).toContain(up.id);
    await saveSealSettings(A.ctx, { certificateId: up.id, tsaEnabled: false });
    const t = await testSealSettings(A.ctx);
    expect(t.subject).toMatch(/TSB ADVOCACIA/);

    // outro escritório não vê nem remove
    await expect(getSealSettings(B.ctx).then((v) => v.certificates)).resolves.toEqual([]);
    await enableMfa(B.ctx.userId);
    await expect(removeSealCertificate(B.ctx, up.id)).rejects.toBeInstanceOf(NotFoundError);

    // remover apaga o material e desliga o selo
    await removeSealCertificate(A.ctx, up.id);
    const gone = await db.certificate.findUniqueOrThrow({ where: { id: up.id } });
    expect(gone).toMatchObject({ pfxEnc: "", passEnc: "" });
    expect(gone.revokedAt).not.toBeNull();
    expect((await getSealSettings(A.ctx)).certificateId).toBeNull();
    await expect(removeSealCertificate(A.ctx, up.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("sem a chave do cofre não envia", async () => {
    const k = process.env.CERT_ENCRYPTION_KEY;
    delete process.env.CERT_ENCRYPTION_KEY;
    try { await expect(uploadSealCertificate(A.ctx, { file: pfx("OUTRO:1"), password: PASS, label: "A1" })).rejects.toThrow(/CERT_ENCRYPTION_KEY/); }
    finally { process.env.CERT_ENCRYPTION_KEY = k; }
  });
});
