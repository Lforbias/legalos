import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { sha256Hex, verifyChain } from "@/lib/signatures/legalos";
import { uploadDocument } from "@/server/services/document.service";
import {
  cancelLegalosRequest, createLegalosRequest, expireDueRequests, getLegalosTrail, getPublicVerification, openPublicLink, publicDocumentBytes, publicSignedCopy, refusePublic, reissueLinks, runLegalosMaintenance,
  sealRequest, sealRequestNow, sendPublicCode, signPublic,
} from "@/server/services/signature-legalos.service";
import { resolveSignature } from "@/server/services/signature.service";
import { addMember, makeOrgWithOwner } from "./helpers";

// Nunca envia mensagem de verdade: e-mail e WhatsApp são interceptados e guardados aqui.
type Sent = { channel: "EMAIL" | "WHATSAPP"; to: string; text: string; attachments?: { filename: string; content: Buffer }[] };
const sent: Sent[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  sendMailSafe: async (m: { to: string; text: string; attachments?: { filename: string; content: Buffer }[] }) => { sent.push({ channel: "EMAIL", to: m.to, text: m.text, attachments: m.attachments }); return { delivered: true }; },
}));
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ sendText: async (to: string, text: string) => { sent.push({ channel: "WHATSAPP", to, text }); return "wa-test"; } }),
}));

let ipSeq = 10;
const meta = () => ({ ipAddress: `10.9.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`, userAgent: "vitest-browser/1.0", correlationId: "t" });
const tokenFrom = (text: string) => /\/assinar\/([A-Za-z0-9_-]{43})/.exec(text)![1]!;
const codeFrom = (text: string) => /: (\d{6})\n/.exec(text)![1]!;
const lastTo = (to: string, kind: "link" | "code") => [...sent].reverse().find((m) => m.to === to && (kind === "link" ? m.text.includes("/assinar/") : /: \d{6}\n/.test(m.text)))!;

async function pdf(pages = 2): Promise<Buffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([400, 400]).drawText(`Procuração — página ${i + 1}`);
  return Buffer.from(await d.save());
}

describe("Assinatura LegalOS — fluxo, segurança e idempotência", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let reader: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let caseId: string;
  let docId: string;
  let docSha: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("lg-a");
    B = await makeOrgWithOwner("lg-b");
    await db.role.create({ data: { organizationId: A.org.id, key: "SO_LEITURA_LG", name: "Só leitura", permissions: ["members:read", "clients:read", "cases:read", "documents:read"] } });
    reader = await addMember(A.org.id, "SO_LEITURA_LG", "lg-leitor");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria da Silva", type: "PERSON" } })).id;
    caseId = (await db.case.create({ data: { organizationId: A.org.id, title: "Ação Maria", status: "ACTIVE" } })).id;
    const buf = await pdf(2);
    const doc = await uploadDocument(A.ctx, { clientId }, { name: "procuracao.pdf", buffer: buf });
    docId = doc.id;
    docSha = sha256Hex(buf);
  });
  afterEach(() => { sent.length = 0; });

  const mk = (over: Record<string, unknown> = {}) => createLegalosRequest(A.ctx, {
    title: "Procuração ad judicia — Maria", kind: "PROCURACAO", clientId, caseId, documentId: docId,
    signers: [{ name: "Maria da Silva", channel: "EMAIL", email: `maria-${Math.random().toString(36).slice(2, 8)}@example.test` }], ...over,
  });
  const signerRows = (id: string) => db.signatureSigner.findMany({ where: { requestId: id }, orderBy: { position: "asc" } });

  /** Abre o link, pede e lê o código, e assina. Cada pessoa usa seu próprio IP simulado. */
  async function signAs(email: string, typedName: string, opts: { code?: string } = {}) {
    const token = tokenFrom(lastTo(email, "link").text);
    const m = meta();
    await sendPublicCode(token, m);
    const code = opts.code ?? codeFrom(lastTo(email, "code").text);
    return { token, m, result: await signPublic(token, { typedName, accepted: true, code }, m) };
  }

  it("fluxo completo com 2 signatários: link, código, assinatura, conclusão só quando todos assinam, PDF selado em Documentos e verificação", async () => {
    const created = await mk({ signers: [
      { name: "Maria da Silva", channel: "EMAIL", email: "maria.fluxo@example.test", cpf: "529.982.247-25" },
      { name: "João Pereira", channel: "EMAIL", email: "joao.fluxo@example.test" },
    ] });
    expect(created.sentTo).toBe(2);
    expect(created.links).toEqual([]); // entregues: o link não volta para o advogado
    const req = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(req).toMatchObject({ provider: "LEGALOS", status: "PENDING", documentId: docId, documentSha256: docSha, clientId, caseId, signerName: "Maria da Silva" });

    const tokenMaria = tokenFrom(lastTo("maria.fluxo@example.test", "link").text);
    const view = await openPublicLink(tokenMaria, meta());
    expect(view).toMatchObject({ state: "ready", title: "Procuração ad judicia — Maria", signerName: "Maria da Silva" });
    expect(await publicDocumentBytes(tokenMaria, meta())).toSatisfy((b: Buffer) => sha256Hex(b) === docSha);

    // nome digitado errado e código errado não assinam
    const m1 = meta();
    await sendPublicCode(tokenMaria, m1);
    await expect(signPublic(tokenMaria, { typedName: "Outra Pessoa", accepted: true, code: "000000" }, m1)).rejects.toThrow(/nome digitado/);
    await expect(signPublic(tokenMaria, { typedName: "Maria da Silva", accepted: false, code: "000000" }, m1)).rejects.toThrow(/ciência/);
    const real = codeFrom(lastTo("maria.fluxo@example.test", "code").text);
    const wrong = real === "000000" ? "000001" : "000000";
    await expect(signPublic(tokenMaria, { typedName: "Maria da Silva", accepted: true, code: wrong }, m1)).rejects.toThrow(/Restam 4/);
    const a1 = await signPublic(tokenMaria, { typedName: "maria da silva", accepted: true, code: real }, m1);
    expect(a1.completed).toBe(false);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("PENDING");
    expect((await db.document.findMany({ where: { externalKey: `legalos-signed:${created.id}` } }))).toHaveLength(0);

    const { result } = await signAs("joao.fluxo@example.test", "João Pereira");
    expect(result.completed).toBe(true);

    const done = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(done.status).toBe("SIGNED");
    expect(done.finalDocumentId).toBeTruthy();
    const sealedDoc = await db.document.findUniqueOrThrow({ where: { id: done.finalDocumentId! } });
    expect(sealedDoc).toMatchObject({ clientId, caseId, mimeType: "application/pdf", sha256: done.finalSha256, externalKey: `legalos-signed:${created.id}`, category: "PROCURACAO" });
    expect((await PDFDocument.load(await (await import("node:fs/promises")).readFile(`${process.env.STORAGE_DIR}/${sealedDoc.storageKey}`))).getPageCount()).toBeGreaterThan(2);

    const signers = await signerRows(created.id);
    expect(signers.every((s) => s.status === "SIGNED" && s.signedAt && s.signedIp && s.signedUserAgent === "vitest-browser/1.0" && s.codeVerifiedHash && s.consentTextHash && s.tokenUsedAt)).toBe(true);
    expect(signers[0]!.typedName).toBe("maria da silva");

    const events = await db.signatureEvent.findMany({ where: { requestId: created.id }, orderBy: { at: "asc" } });
    const types = events.map((e) => e.type);
    for (const t of ["CREATED", "SENT", "OPENED", "CODE_SENT", "CODE_FAILED", "CODE_VERIFIED", "SIGNED", "COMPLETED", "SEALED"]) expect(types).toContain(t);
    expect(verifyChain(events)).toBe(true);
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, resourceId: created.id, action: { in: ["signature.create", "signature.signed", "signature.signed_saved"] } } })).toBe(3);

    // a trilha para o escritório e a verificação pública (mascarada, sem IP)
    const trail = await getLegalosTrail(A.ctx, created.id);
    expect(trail.chainOk).toBe(true);
    expect(trail.events.some((e) => e.ip)).toBe(true);
    const pub = await getPublicVerification(created.id, meta());
    expect(pub).toMatchObject({ status: "SIGNED", finalSha256: done.finalSha256, originalSha256: docSha, chainOk: true, sealed: true });
    const dump = JSON.stringify(pub);
    expect(dump).not.toContain("maria.fluxo@example.test");
    expect(dump).not.toContain("529.982.247-25");
    expect(dump).not.toContain("10.9.");
    expect(pub!.signers[0]!.cpf).toBe("***.982.***-**");
    expect(await getPublicVerification("não-existe", meta())).toBeNull();
    expect(await getPublicVerification("00000000-0000-4000-8000-000000000000", meta())).toBeNull();
  });

  it("sem LEGALOS_SIGNED_COPY_AUTO nada é enviado aos signatários; a cópia continua no link pessoal", async () => {
    vi.stubEnv("LEGALOS_SIGNED_COPY_AUTO", "");
    try {
      const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.semenvio@example.test" }] });
      const { token } = await signAs("maria.semenvio@example.test", "Maria da Silva");
      await sealRequest(created.id, A.org.id);
      expect(sent.filter((m) => m.to === "maria.semenvio@example.test" && m.attachments?.length)).toEqual([]);
      expect(await db.signatureEvent.count({ where: { requestId: created.id, type: "COPY_SENT" } })).toBe(0);
      expect(await publicSignedCopy(token, meta())).not.toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("cópia assinada: só quem assinou, pelo próprio link e por tempo limitado; com o envio ligado, cada signatário recebe o PDF uma única vez", async () => {
    vi.stubEnv("LEGALOS_SIGNED_COPY_AUTO", "1");
    onTestFinished(() => void vi.unstubAllEnvs());
    const created = await mk({ signers: [
      { name: "Maria da Silva", channel: "EMAIL", email: "maria.copia@example.test" },
      { name: "João Pereira", channel: "EMAIL", email: "joao.copia@example.test" },
    ] });
    const first = await signAs("maria.copia@example.test", "Maria da Silva");
    const joaoToken = tokenFrom(lastTo("joao.copia@example.test", "link").text);
    expect(await publicSignedCopy(first.token, meta())).toBeNull(); // falta o João
    expect(await publicSignedCopy(joaoToken, meta())).toBeNull(); // ainda não assinou
    const second = await signAs("joao.copia@example.test", "João Pereira");

    const done = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    for (const token of [first.token, second.token]) {
      const copy = await publicSignedCopy(token, meta());
      expect(sha256Hex(copy!.bytes)).toBe(done.finalSha256);
      expect((await openPublicLink(token, meta())).copyReady).toBe(true);
    }
    expect(await publicSignedCopy("a".repeat(43), meta())).toBeNull();
    expect(await publicSignedCopy(first.token, meta(), new Date(Date.now() + 31 * 86_400_000))).toBeNull();

    const copies = () => sent.filter((m) => m.attachments?.length);
    expect(copies().map((m) => m.to).sort()).toEqual(["joao.copia@example.test", "maria.copia@example.test"]);
    expect(sha256Hex(copies()[0]!.attachments![0]!.content)).toBe(done.finalSha256);
    await sealRequest(created.id, A.org.id);
    expect(copies()).toHaveLength(2);
    expect(verifyChain(await db.signatureEvent.findMany({ where: { requestId: created.id }, orderBy: { at: "asc" } }))).toBe(true);
  });

  it("o token nunca é guardado: só o hash está no banco, nos eventos e na auditoria", async () => {
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.hash@example.test" }] });
    const token = tokenFrom(lastTo("maria.hash@example.test", "link").text);
    const m = meta();
    await sendPublicCode(token, m);
    const code = codeFrom(lastTo("maria.hash@example.test", "code").text);
    await signPublic(token, { typedName: "Maria da Silva", accepted: true, code }, m);
    const dump = JSON.stringify([
      await db.signatureSigner.findMany({ where: { requestId: created.id } }), await db.signatureEvent.findMany({ where: { requestId: created.id } }),
      await db.signatureRequest.findUnique({ where: { id: created.id } }), await db.auditLog.findMany({ where: { resourceId: created.id } }),
    ]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(`"${code}"`);
    expect(sent.every((s) => s.channel === "EMAIL")).toBe(true);
  });

  it("código: expira em 10 min, vale uma vez, esgota em 5 erros e respeita intervalo e limite de envios", async () => {
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.codigo@example.test" }] });
    const token = tokenFrom(lastTo("maria.codigo@example.test", "link").text);
    const t0 = new Date();
    const m = meta();
    await sendPublicCode(token, m, t0);
    await expect(sendPublicCode(token, m, new Date(t0.getTime() + 10_000))).rejects.toThrow(/Aguarde um minuto/);
    const c1 = codeFrom(lastTo("maria.codigo@example.test", "code").text);
    // expirou
    await expect(signPublic(token, { typedName: "Maria da Silva", accepted: true, code: c1 }, m, new Date(t0.getTime() + 11 * 60_000))).rejects.toThrow(/expirou/);
    // novo código; 5 erros esgotam e até o certo deixa de valer
    await sendPublicCode(token, m, new Date(t0.getTime() + 12 * 60_000));
    const c2 = codeFrom(lastTo("maria.codigo@example.test", "code").text);
    const bad = c2 === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) await expect(signPublic(token, { typedName: "Maria da Silva", accepted: true, code: bad }, meta(), new Date(t0.getTime() + 13 * 60_000))).rejects.toThrow(/incorreto/);
    await expect(signPublic(token, { typedName: "Maria da Silva", accepted: true, code: c2 }, meta(), new Date(t0.getTime() + 13 * 60_000))).rejects.toThrow(/novo|esgotadas|expirou/);
    expect((await signerRows(created.id))[0]!.status).toBe("PENDING");
    // limite de envios por link
    let at = t0.getTime() + 14 * 60_000;
    for (let i = 0; i < 3; i++) { await sendPublicCode(token, meta(), new Date(at)); at += 61_000; }
    await expect(sendPublicCode(token, meta(), new Date(at))).rejects.toThrow(/Limite de códigos/);
    // um código aceito não vale de novo
    const done = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.uso@example.test" }] });
    const r = await signAs("maria.uso@example.test", "Maria da Silva");
    await expect(signPublic(r.token, { typedName: "Maria da Silva", accepted: true, code: "123456" }, meta())).rejects.toThrow(/não é mais válido/);
    expect(done.id).toBeTruthy();
  });

  it("link de uso único; reenviar gera token novo e invalida o anterior; só o dono do escritório reenvia", async () => {
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.reenvio@example.test" }] });
    const oldToken = tokenFrom(lastTo("maria.reenvio@example.test", "link").text);
    const r = await reissueLinks(A.ctx, created.id);
    expect(r.sent).toBe(1);
    const newToken = tokenFrom(lastTo("maria.reenvio@example.test", "link").text);
    expect(newToken).not.toBe(oldToken);
    expect((await openPublicLink(oldToken, meta())).state).toBe("invalid");
    await expect(sendPublicCode(oldToken, meta())).rejects.toThrow(/não é mais válido/);
    expect((await openPublicLink(newToken, meta())).state).toBe("ready");
    const row = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.remindersCount).toBe(1);
    expect(row.lastReminderAt).toBeTruthy();
    await expect(reissueLinks(B.ctx, created.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(reissueLinks(reader.ctx, created.id)).rejects.toBeInstanceOf(ForbiddenError);
    // assinou → o link não serve mais
    const m = meta();
    await sendPublicCode(newToken, m);
    await signPublic(newToken, { typedName: "Maria da Silva", accepted: true, code: codeFrom(lastTo("maria.reenvio@example.test", "code").text) }, m);
    expect((await openPublicLink(newToken, meta())).state).toBe("completed");
    await expect(sendPublicCode(newToken, meta())).rejects.toThrow(/não é mais válido/);
    await expect(reissueLinks(A.ctx, created.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("expiração: depois do prazo o link não assina, o pedido vira expirado e a rotina é idempotente", async () => {
    const created = await mk({ expiresInDays: 1, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.exp@example.test" }] });
    const token = tokenFrom(lastTo("maria.exp@example.test", "link").text);
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect((await openPublicLink(token, meta(), later)).state).toBe("expired");
    await expect(sendPublicCode(token, meta(), later)).rejects.toThrow(/não é mais válido/);
    const row = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({ status: "CANCELED" });
    expect(row.expiredAt).toBeTruthy();
    expect((await signerRows(created.id))[0]!.status).toBe("EXPIRED");
    expect((await db.signatureEvent.findMany({ where: { requestId: created.id, type: "EXPIRED" } }))).toHaveLength(1);
    expect(await expireDueRequests(later)).toBe(0);
    expect(await publicDocumentBytes(token, meta(), later)).toBeNull();
    expect((await getPublicVerification(created.id, meta()))!.status).toBe("EXPIRED");
    // rotina expira em lote
    const c2 = await mk({ expiresInDays: 1, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.exp2@example.test" }] });
    const out = await runLegalosMaintenance(later);
    expect(out.expired).toBeGreaterThanOrEqual(1);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: c2.id } })).expiredAt).toBeTruthy();
    await expect(reissueLinks(A.ctx, c2.id, undefined, later)).rejects.toBeInstanceOf(ConflictError);
  });

  it("em ordem: o 2º só recebe o link quando o 1º assina e não consegue assinar antes", async () => {
    const wa = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Escritório (teste)", provider: "META", phoneNumberId: "9500123456", tokenEnc: "TESTE", isPrimary: true, enabled: true } });
    try { await sequentialFlow(); } finally { await db.whatsappAccount.delete({ where: { id: wa.id } }); }
  });

  async function sequentialFlow() {
    const created = await mk({ sequential: true, signers: [
      { name: "Maria da Silva", channel: "EMAIL", email: "maria.ordem@example.test" },
      { name: "João Pereira", channel: "WHATSAPP", phone: "(11) 98765-4321" },
    ] });
    expect(created.sentTo).toBe(1);
    expect(sent.some((s) => s.channel === "WHATSAPP")).toBe(false);
    const [s1, s2] = await signerRows(created.id);
    expect(s1!.tokenHash).toBeTruthy();
    expect(s2!.tokenHash).toBeNull();
    await expect(reissueLinks(A.ctx, created.id, s2!.id)).rejects.toBeInstanceOf(ConflictError);
    await signAs("maria.ordem@example.test", "Maria da Silva");
    const waMsg = sent.find((s) => s.channel === "WHATSAPP");
    expect(waMsg?.to).toBe("5511987654321");
    const t2 = tokenFrom(waMsg!.text);
    expect((await openPublicLink(t2, meta())).state).toBe("ready");
    // código por WhatsApp
    const m = meta();
    await sendPublicCode(t2, m);
    const code = codeFrom([...sent].reverse().find((s) => s.channel === "WHATSAPP" && /: \d{6}\n/.test(s.text))!.text);
    expect((await signPublic(t2, { typedName: "João Pereira", accepted: true, code }, m)).completed).toBe(true);
  }

  it("recusa pelo signatário encerra tudo; cancelar pelo escritório revoga os links; 'assinada' manual é barrada", async () => {
    const r = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.recusa@example.test" }, { name: "João Pereira", channel: "EMAIL", email: "joao.recusa@example.test" }] });
    const tj = tokenFrom(lastTo("joao.recusa@example.test", "link").text);
    await refusePublic(tj, "Não concordo com a cláusula 3", meta());
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("REFUSED");
    expect((await signerRows(r.id)).map((s) => s.status)).toEqual(["CANCELED", "REFUSED"]);
    expect((await openPublicLink(tokenFrom(lastTo("maria.recusa@example.test", "link").text), meta())).state).toBe("refused");

    const c = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.cancela@example.test" }] });
    const tc = tokenFrom(lastTo("maria.cancela@example.test", "link").text);
    await expect(resolveSignature(A.ctx, c.id, { outcome: "SIGNED" })).rejects.toBeInstanceOf(ValidationError);
    await resolveSignature(A.ctx, c.id, { outcome: "CANCELED" });
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("CANCELED");
    expect((await openPublicLink(tc, meta())).state).toBe("canceled");
    await expect(sendPublicCode(tc, meta())).rejects.toThrow(/não é mais válido/);
    await expect(cancelLegalosRequest(A.ctx, c.id)).rejects.toBeInstanceOf(ConflictError);
    expect(await publicDocumentBytes(tc, meta())).toBeNull();
  });

  it("PDF selado é idempotente (chave por pedido + SHA-256), inclusive com execuções simultâneas", async () => {
    const r = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.idem@example.test" }] });
    await signAs("maria.idem@example.test", "Maria da Silva");
    const key = `legalos-signed:${r.id}`;
    const row = await db.signatureRequest.findUniqueOrThrow({ where: { id: r.id } });
    expect(await db.document.count({ where: { organizationId: A.org.id, externalKey: key } })).toBe(1);
    const again = await Promise.all([sealRequest(r.id, A.org.id), sealRequest(r.id, A.org.id), sealRequest(r.id, A.org.id)]);
    expect(again.every((x) => x.status === "already")).toBe(true);
    expect(await db.document.count({ where: { organizationId: A.org.id, externalKey: key } })).toBe(1);
    expect(await db.document.count({ where: { organizationId: A.org.id, name: { contains: "assinado" }, caseId, sha256: row.finalSha256! } })).toBe(1);
    // botão manual com o documento intacto também não duplica
    expect((await sealRequestNow(A.ctx, r.id)).status).toBe("already");
    // simulação de falha na primeira selagem: a rotina refaz uma única vez
    await db.document.update({ where: { id: row.finalDocumentId! }, data: { deletedAt: new Date() } });
    await db.signatureRequest.update({ where: { id: r.id }, data: { finalDocumentId: null, finalSha256: null, sealedAt: null } });
    expect((await sealRequest(r.id, A.org.id)).status).toBe("skipped"); // excluído de propósito: não ressuscita sozinho
    expect((await sealRequestNow(A.ctx, r.id)).status).toBe("sealed"); // manual refaz
    expect(await db.document.count({ where: { organizationId: A.org.id, externalKey: key, deletedAt: null } })).toBe(1);
    await expect(sealRequestNow(B.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("isolamento entre escritórios em todas as operações do escritório", async () => {
    const r = await mk();
    await expect(createLegalosRequest(B.ctx, { title: "Xyz", documentId: docId, clientId, signers: [{ name: "Fulano de Tal", channel: "EMAIL", email: "f@example.test" }] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getLegalosTrail(B.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancelLegalosRequest(B.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(reissueLinks(B.ctx, r.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(resolveSignature(B.ctx, r.id, { outcome: "CANCELED" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await db.signatureEvent.count({ where: { organizationId: B.org.id } }))).toBe(0);
  });

  it("criação: permissão, PDF inválido, signatário inválido, WhatsApp sem conta e limite de tamanho", async () => {
    const base = { title: "Contrato", clientId, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.val@example.test" }] };
    await expect(createLegalosRequest(reader.ctx, { ...base, documentId: docId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createLegalosRequest(A.ctx, { ...base })).rejects.toBeInstanceOf(ValidationError); // sem PDF
    await expect(createLegalosRequest(A.ctx, base, { name: "x.pdf", buffer: Buffer.from("isto não é um pdf") })).rejects.toThrow(/PDF/);
    await expect(createLegalosRequest(A.ctx, base, { name: "x.pdf", buffer: Buffer.from("%PDF-1.4\nlixo que não abre") })).rejects.toThrow(/Não consegui abrir/);
    await expect(createLegalosRequest(A.ctx, base, { name: "x.pdf", buffer: Buffer.alloc(9 * 1024 * 1024, 1) })).rejects.toThrow(/8 MB/);
    const file = { name: "n.pdf", buffer: await pdf(1) };
    await expect(createLegalosRequest(A.ctx, { ...base, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "ruim" }] }, file)).rejects.toThrow(/e-mail/i);
    await expect(createLegalosRequest(A.ctx, { ...base, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "a@b.co", cpf: "111.111.111-11" }] }, file)).rejects.toThrow(/CPF/);
    await expect(createLegalosRequest(A.ctx, { ...base, signers: [{ name: "Maria da Silva", channel: "WHATSAPP", phone: "(11) 98765-4321" }] }, file)).rejects.toThrow(/WhatsApp do escritório/);
    await expect(createLegalosRequest(A.ctx, { ...base, signers: [] }, file)).rejects.toThrow(/ao menos um/);
    await expect(createLegalosRequest(A.ctx, { ...base, documentId: "00000000-0000-4000-8000-000000000000" })).rejects.toBeInstanceOf(NotFoundError);
    // upload novo: guardado em Documentos antes de assinar
    const before = await db.document.count({ where: { organizationId: A.org.id, clientId } });
    const ok = await createLegalosRequest(A.ctx, base, file);
    expect(await db.document.count({ where: { organizationId: A.org.id, clientId } })).toBe(before + 1);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: ok.id } })).documentSha256).toBe(sha256Hex(file.buffer));
  });

  it("a trilha de eventos é append-only no banco (UPDATE/DELETE direto falham), mas excluir o pedido leva a trilha junto", async () => {
    const r = await mk();
    const ev = await db.signatureEvent.findFirstOrThrow({ where: { requestId: r.id } });
    await expect(db.$executeRaw`UPDATE signature_events SET type = 'SIGNED' WHERE id = ${ev.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(db.$executeRaw`DELETE FROM signature_events WHERE id = ${ev.id}::uuid`).rejects.toThrow(/append-only/);
    await expect(db.signatureEvent.update({ where: { id: ev.id }, data: { type: "SIGNED" } })).rejects.toThrow();
    expect(await db.signatureEvent.count({ where: { id: ev.id } })).toBe(1);
    await db.signatureRequest.delete({ where: { id: r.id } }); // cascata
    expect(await db.signatureEvent.count({ where: { requestId: r.id } })).toBe(0);
  });
});
