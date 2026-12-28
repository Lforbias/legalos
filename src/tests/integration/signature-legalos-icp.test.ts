import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { totpCode, totpStep } from "@/lib/security/totp";
import { uploadCertificate } from "@/server/services/certificate.service";
import { uploadDocument } from "@/server/services/document.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { createLegalosRequest, getPublicVerification, getSealSettings, saveSealSettings, sealRequestNow, sendPublicCode, signPublic, testSealSettings } from "@/server/services/signature-legalos.service";
import { makeTestPfx } from "../fixtures/make-pfx";
import { META, addMember, makeOrgWithOwner } from "./helpers";

const sent: { to: string; text: string }[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  sendMailSafe: async (m: { to: string; text: string }) => { sent.push({ to: m.to, text: m.text }); return { delivered: true }; },
}));

const PASS = "senha-selo";
let ip = 40;
const meta = () => ({ ipAddress: `10.8.0.${ip++}`, userAgent: "vitest/1.0", correlationId: "t" });

describe("Assinatura LegalOS — selo ICP-Brasil (PAdES) e carimbo do tempo", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let certId: string;
  let docId: string;
  let clientId: string;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("lgicp-a");
    B = await makeOrgWithOwner("lgicp-b");
    lawyer = await addMember(A.org.id, "LAWYER", "lgicp-adv");
    const u = await db.user.findUniqueOrThrow({ where: { id: A.ctx.userId } });
    const s = await startEnrollment(u.id, u.email);
    await confirmEnrollment(u.id, totpCode(s.secret, totpStep()), META);
    certId = (await uploadCertificate(A.ctx, { file: makeTestPfx({ password: PASS, cn: "TSB ADVOCACIA:12345678000199" }), password: PASS, label: "A1 do escritório", ownerUserId: A.ctx.userId })).id;
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria Selo", type: "PERSON" } })).id;
    const d = await PDFDocument.create();
    d.addPage([400, 400]).drawText("Contrato");
    docId = (await uploadDocument(A.ctx, { clientId }, { name: "contrato.pdf", buffer: Buffer.from(await d.save()) })).id;
  });
  afterEach(() => { sent.length = 0; delete process.env.SIGNATURE_TSA_ALLOW_LOCAL; });

  async function signedRequest(email: string) {
    const created = await createLegalosRequest(A.ctx, { title: "Contrato selo", kind: "CONTRATO", clientId, documentId: docId, signers: [{ name: "Maria Selo", channel: "EMAIL", email }] });
    const link = sent.find((m) => m.to === email && m.text.includes("/assinar/"))!;
    const token = /\/assinar\/([A-Za-z0-9_-]{43})/.exec(link.text)![1]!;
    const m = meta();
    await sendPublicCode(token, m);
    const code = /: (\d{6})\r?\n/.exec([...sent].reverse().find((x) => x.to === email && /: \d{6}\r?\n/.test(x.text))!.text)![1]!;
    await signPublic(token, { typedName: "Maria Selo", accepted: true, code }, m);
    return created.id;
  }
  const sealedBytes = async (id: string) => {
    const r = await db.signatureRequest.findUniqueOrThrow({ where: { id } });
    const doc = await db.document.findUniqueOrThrow({ where: { id: r.finalDocumentId! } });
    return { r, bytes: await readFile(`${process.env.STORAGE_DIR}/${doc.storageKey}`) };
  };

  it("sem selo configurado o PDF final continua sendo só o selo do LegalOS", async () => {
    const id = await signedRequest("sem-selo@example.test");
    const { r, bytes } = await sealedBytes(id);
    expect(r.icpSubject).toBeNull();
    expect(bytes.toString("latin1")).not.toContain("/ByteRange");
  });

  it("só quem gerencia E assina com certificados configura; outro escritório não enxerga o certificado", async () => {
    await expect(getSealSettings(lawyer.ctx)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveSealSettings(lawyer.ctx, { certificateId: certId, tsaEnabled: false })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveSealSettings(B.ctx, { certificateId: certId, tsaEnabled: false })).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveSealSettings(A.ctx, { certificateId: certId, tsaEnabled: true, tsaUrl: "http://exemplo.test/tsa" })).rejects.toThrow(/https/);
    await expect(saveSealSettings(A.ctx, { certificateId: certId, tsaEnabled: true, tsaUrl: "https://10.0.0.5/tsa" })).rejects.toThrow(/rede interna/);
    await expect(saveSealSettings(A.ctx, { certificateId: null, tsaEnabled: true, tsaUrl: "https://tsa.example.test" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("com selo: PDF final recebe assinatura digital do escritório, uso do certificado é registrado e a verificação mostra o selo", async () => {
    await saveSealSettings(A.ctx, { certificateId: certId, tsaEnabled: false });
    expect((await getSealSettings(A.ctx)).certificateId).toBe(certId);
    const test = await testSealSettings(A.ctx);
    expect(test).toMatchObject({ subject: "TSB ADVOCACIA:12345678000199", timestamped: false });

    const before = await db.certificateUsage.count({ where: { certificateId: certId, purpose: { contains: "Selo ICP" } } });
    const id = await signedRequest("com-selo@example.test");
    const { r, bytes } = await sealedBytes(id);
    const text = bytes.toString("latin1");
    expect(text).toContain("/adbe.pkcs7.detached");
    expect(text).toContain("/ByteRange");
    expect(r).toMatchObject({ icpSubject: "TSB ADVOCACIA:12345678000199", icpIssuer: "AC TESTE SINTETICA", timestampedAt: null });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
    expect(await db.certificateUsage.count({ where: { certificateId: certId, purpose: { contains: "Selo ICP" } } })).toBe(before + 1);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "certificate.use", resourceId: certId } })).toBeGreaterThan(0);
    const v = await getPublicVerification(id, meta());
    expect(v?.icp).toMatchObject({ subject: "TSB ADVOCACIA:12345678000199", timestampedAt: null });
    // o segredo do certificado nunca aparece no evento nem na verificação
    expect(JSON.stringify(v)).not.toContain(PASS);
  });

  it("carimbo do tempo indisponível: a rotina automática não entrega sem o carimbo configurado; o botão manual entrega e avisa", async () => {
    process.env.SIGNATURE_TSA_ALLOW_LOCAL = "1";
    await saveSealSettings(A.ctx, { certificateId: certId, tsaEnabled: true, tsaUrl: "http://127.0.0.1:9/tsa" });
    const id = await signedRequest("tsa-fora@example.test");
    const pending = await db.signatureRequest.findUniqueOrThrow({ where: { id } });
    expect(pending.status).toBe("SIGNED");
    expect(pending.finalDocumentId).toBeNull(); // aguardando nova tentativa da rotina
    await sealRequestNow(A.ctx, id);
    const { r, bytes } = await sealedBytes(id);
    expect(r.icpNote).toMatch(/Selo ICP-Brasil não aplicado/);
    expect(r.icpSubject).toBeNull();
    expect(bytes.toString("latin1")).not.toContain("/ByteRange");
    await saveSealSettings(A.ctx, { certificateId: null, tsaEnabled: false });
  });
});
