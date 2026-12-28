import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { ocrTools } from "@/lib/ocr/extract";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { openBytes, certKey } from "@/lib/security/pfx";
import { verifyChain, sha256Hex } from "@/lib/signatures/legalos";
import { uploadDocument } from "@/server/services/document.service";
import {
  createLegalosRequest, expireDueRequests, getLegalosTrail, getPublicVerification, legalosCapabilities, openPublicLink, runLegalosMaintenance, sendPublicCode, signPublic,
} from "@/server/services/signature-legalos.service";
import { decideIdentity, getIdentityReview, purgeExpiredIdentity, purgeIdentityFiles, readIdentityFile, submitIdentity } from "@/server/services/signature-identity.service";
import { jpegImage, pngImage } from "../fixtures/images";
import { addMember, makeOrgWithOwner } from "./helpers";

const run = promisify(execFile);

// Nunca envia mensagem de verdade.
type Sent = { channel: "EMAIL" | "WHATSAPP"; to: string; text: string };
const sent: Sent[] = [];
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  sendMailSafe: async (m: { to: string; text: string }) => { sent.push({ channel: "EMAIL", to: m.to, text: m.text }); return { delivered: true }; },
}));
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({ sendText: async (to: string, text: string) => { sent.push({ channel: "WHATSAPP", to, text }); return "wa-test"; } }),
}));
// OCR de imagem simulado (texto controlado pelo teste); PDF e o resto usam a leitura real.
let ocrText = "";
let ocrStatus: "EXTRACTED" | "UNAVAILABLE" = "EXTRACTED";
vi.mock("@/lib/ocr/extract", async (load) => {
  const real = await load<typeof import("@/lib/ocr/extract")>();
  return {
    ...real,
    extractText: async (buf: Buffer, ext: string) => (ext === "png" || ext === "jpg" ? { status: ocrStatus, method: "ocr:mock", text: ocrStatus === "EXTRACTED" ? ocrText : "", pages: 1, error: null } : real.extractText(buf, ext)),
  };
});

let ipSeq = 10;
const meta = () => ({ ipAddress: `10.8.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`, userAgent: "vitest-browser/1.0", correlationId: "t" });
const tokenFrom = (text: string) => /\/assinar\/([A-Za-z0-9_-]{43})/.exec(text)![1]!;
const codeFrom = (text: string) => /: (\d{6})\n/.exec(text)![1]!;
const lastTo = (to: string, kind: "link" | "code") => [...sent].reverse().find((m) => m.to === to && (kind === "link" ? m.text.includes("/assinar/") : /: \d{6}\n/.test(m.text)))!;

async function pdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 400]).drawText("Procuração — identidade");
  return Buffer.from(await d.save());
}

const CPF_MARIA = "529.982.247-25";
const CPF_JOAO = "111.444.777-35";
const DOC_MARIA = `REPÚBLICA FEDERATIVA DO BRASIL\nNOME MARIA DA SILVA\nCPF ${CPF_MARIA}`;
const DOC_JOAO = `NOME JOAO PEREIRA\nCPF ${CPF_JOAO}`;

describe("Assinatura LegalOS — verificação de identidade (documento + selfie)", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let reader: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let docId: string;
  let seed = 1;
  const oldKey = process.env.CERT_ENCRYPTION_KEY;

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    A = await makeOrgWithOwner("id-a");
    B = await makeOrgWithOwner("id-b");
    await db.role.create({ data: { organizationId: A.org.id, key: "SO_LEITURA_ID", name: "Só leitura", permissions: ["members:read", "clients:read", "cases:read", "documents:read"] } });
    reader = await addMember(A.org.id, "SO_LEITURA_ID", "id-leitor");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria da Silva", type: "PERSON" } })).id;
    docId = (await uploadDocument(A.ctx, { clientId }, { name: "procuracao.pdf", buffer: await pdf() })).id;
    return () => { if (oldKey === undefined) delete process.env.CERT_ENCRYPTION_KEY; else process.env.CERT_ENCRYPTION_KEY = oldKey; };
  });
  afterEach(() => { sent.length = 0; ocrText = DOC_MARIA; ocrStatus = "EXTRACTED"; });

  const mk = (over: Record<string, unknown> = {}) => createLegalosRequest(A.ctx, {
    title: "Procuração com identidade", kind: "PROCURACAO", clientId, documentId: docId, requireIdentity: true,
    signers: [{ name: "Maria da Silva", channel: "EMAIL", email: `maria-${Math.random().toString(36).slice(2, 8)}@example.test`, cpf: CPF_MARIA }], ...over,
  });
  const imgs = (selfie = true, back = false) => {
    const files = [{ kind: "FRONT", buffer: pngImage(640, 520, seed++) }];
    if (back) files.push({ kind: "BACK", buffer: pngImage(640, 520, seed++) });
    if (selfie) files.push({ kind: "SELFIE", buffer: jpegImage(800, 600, seed++) });
    return files;
  };
  const upload = (token: string, files = imgs(), accepted = true, m = meta()) => submitIdentity(token, { accepted, files }, m);
  const linkOf = (email: string) => tokenFrom(lastTo(email, "link").text);
  const signNow = async (token: string, name: string, email: string) => {
    const m = meta();
    await sendPublicCode(token, m);
    return signPublic(token, { typedName: name, accepted: true, code: codeFrom(lastTo(email, "code").text) }, m);
  };
  const approveAll = (requestId: string) => db.signatureIdentityCheck.findMany({ where: { requestId, decision: "PENDING" } }).then(async (cs) => { for (const c of cs) await decideIdentity(A.ctx, c.id, { decision: "APPROVED", confirmedViewing: true }); });

  it("criação: exige CPF de todos, chave do cofre e informa as capacidades do servidor", async () => {
    await expect(mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "m@example.test" }] })).rejects.toThrow(/informe o CPF/i);
    delete process.env.CERT_ENCRYPTION_KEY;
    await expect(mk()).rejects.toThrow(/ainda não está liberada/);
    expect(await legalosCapabilities(A.ctx)).toMatchObject({ identityVault: false });
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(await legalosCapabilities(A.ctx)).toMatchObject({ identityVault: true, retentionDays: 365 });
    const ok = await mk();
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: ok.id } })).requireIdentity).toBe(true);
    expect((await db.signatureEvent.findFirstOrThrow({ where: { requestId: ok.id, type: "CREATED" } })).data).toMatchObject({ requireIdentity: true });
  });

  it("fluxo: sem enviar as imagens não assina; envia (cifradas); assina; o pedido só conclui quando o advogado aprova; PDF selado leva os hashes", async () => {
    const email = "maria.fluxo-id@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token = linkOf(email);
    const view = await openPublicLink(token, meta());
    expect(view.state).toBe("ready");
    expect(view.identity).toMatchObject({ required: true, submitted: false, retentionDays: 365 });
    expect(view.identity!.notice).toMatch(/art\. 7º, V e VI/);

    // antes das imagens: a assinatura é recusada (e não gasta tentativa de código)
    await expect(signPublic(token, { typedName: "Maria da Silva", accepted: true, code: "123456" }, meta())).rejects.toThrow(/Envie a foto do documento e a selfie/);

    const files = imgs(true, true);
    expect(await upload(token, files)).toEqual({ submitted: true });
    const check = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id }, include: { files: { orderBy: { createdAt: "asc" } } } });
    expect(check).toMatchObject({ attempt: 1, ocrStatus: "MATCH", cpfMatch: true, nameMatch: true, decision: "PENDING", organizationId: A.org.id });
    expect(check.files.map((f) => f.kind).sort()).toEqual(["BACK", "FRONT", "SELFIE"]);

    // em repouso: cifrado (não é a imagem), abre com a chave do cofre e confere o hash
    const front = check.files.find((f) => f.kind === "FRONT")!;
    const raw = await readFile(`${process.env.STORAGE_DIR}/${front.storageKey}`, "utf8");
    expect(raw.startsWith("v1.")).toBe(true);
    expect(raw).not.toContain("PNG");
    const clear = openBytes(raw, certKey()!);
    expect(sha256Hex(clear)).toBe(front.sha256);
    expect(clear.equals(files[0]!.buffer)).toBe(true);

    // a trilha guarda o resultado e os hashes, nunca o texto lido nem as imagens
    const submitted = await db.signatureEvent.findFirstOrThrow({ where: { requestId: created.id, type: "IDENTITY_SUBMITTED" } });
    expect(submitted.data).toMatchObject({ checkId: check.id, ocrStatus: "MATCH", cpfMatch: true, nameMatch: true });
    expect(JSON.stringify(submitted.data)).not.toContain("52998224725");
    expect(JSON.stringify(submitted.data)).not.toContain("REPÚBLICA");
    expect((submitted.data as { files: { sha256: string }[] }).files.map((f) => f.sha256)).toContain(front.sha256);

    // assina: a assinatura fica registrada, mas o pedido NÃO conclui e nada é selado ainda
    const r = await signNow(token, "Maria da Silva", email);
    expect(r.completed).toBe(false);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("PENDING");
    expect(await db.document.count({ where: { externalKey: `legalos-signed:${created.id}` } })).toBe(0);
    expect((await openPublicLink(token, meta()))).toMatchObject({ state: "signed", awaitingReview: true });
    expect((await db.signatureEvent.findMany({ where: { requestId: created.id } })).map((e) => e.type)).not.toContain("COMPLETED");

    // revisão do advogado: precisa confirmar que viu; aprova; conclui e sela
    const review = await getIdentityReview(A.ctx, created.id);
    expect(review.signers[0]!.checks[0]).toMatchObject({ ocrLabel: "Conferido pela leitura automática", decision: "PENDING", cpfMatch: true });
    await expect(decideIdentity(A.ctx, check.id, { decision: "APPROVED" })).rejects.toThrow(/Confirme que conferiu/);
    const out = await decideIdentity(A.ctx, check.id, { decision: "APPROVED", confirmedViewing: true, note: "Documento legível" });
    expect(out).toEqual({ decision: "APPROVED", completed: true });
    const done = await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(done.status).toBe("SIGNED");
    expect(done.finalDocumentId).toBeTruthy();
    const decided = await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: check.id } });
    expect(decided).toMatchObject({ decision: "APPROVED", decidedById: A.owner.id, decisionNote: "Documento legível" });
    expect(decided.retainUntil.getTime() - decided.decidedAt!.getTime()).toBeCloseTo(365 * 86_400_000, -4);

    const events = await db.signatureEvent.findMany({ where: { requestId: created.id }, orderBy: { at: "asc" } });
    const types = events.map((e) => e.type);
    expect(types.indexOf("IDENTITY_SUBMITTED")).toBeLessThan(types.indexOf("SIGNED"));
    expect(types.indexOf("IDENTITY_APPROVED")).toBeLessThan(types.indexOf("COMPLETED"));
    expect(types.indexOf("COMPLETED")).toBeLessThan(types.indexOf("SEALED"));
    expect(verifyChain(events)).toBe(true);
    expect((await getLegalosTrail(A.ctx, created.id)).chainOk).toBe(true);

    // o certificado do PDF selado traz hash de cada imagem e a revisão humana (quando o servidor tem pdftotext)
    if ((await ocrTools()).pdf) {
      const sealed = await db.document.findUniqueOrThrow({ where: { id: done.finalDocumentId! } });
      const dir = await mkdtemp(path.join(os.tmpdir(), "id-cert-"));
      try {
        await writeFile(path.join(dir, "s.pdf"), await readFile(`${process.env.STORAGE_DIR}/${sealed.storageKey}`));
        const text = (await run("pdftotext", ["-layout", path.join(dir, "s.pdf"), "-"])).stdout.replace(/\s+/g, " ");
        for (const f of check.files) expect(text.replace(/ /g, "")).toContain(f.sha256);
        expect(text).toContain("Conferido pela leitura automática");
        expect(text).toMatch(/decisão final foram de pessoa do escritório/);
      } finally { await rm(dir, { recursive: true, force: true }); }
    }

    // verificação pública: mostra a aprovação, nunca envio/reprovação/OCR/arquivos
    const pub = await getPublicVerification(created.id, meta());
    expect(pub!.events.map((e) => e.type)).toContain("IDENTITY_APPROVED");
    expect(pub!.events.map((e) => e.type)).not.toContain("IDENTITY_SUBMITTED");
    expect(JSON.stringify(pub)).not.toContain(front.sha256);
  });

  it("OCR que não confere vira 'precisa de revisão'; reprovar anula a assinatura, derruba o link antigo e reenvia um novo; o segundo envio é aprovado", async () => {
    const email = "maria.reprova@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token1 = linkOf(email);
    ocrText = DOC_JOAO; // documento de outra pessoa
    await upload(token1);
    const c1 = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id, attempt: 1 } });
    expect(c1).toMatchObject({ ocrStatus: "REVIEW", cpfMatch: false, cpfRead: true });
    await signNow(token1, "Maria da Silva", email);
    expect((await db.signatureSigner.findFirstOrThrow({ where: { requestId: created.id } })).status).toBe("SIGNED");

    await expect(decideIdentity(A.ctx, c1.id, { decision: "REJECTED", confirmedViewing: true })).rejects.toThrow(/motivo/);
    sent.length = 0;
    const rej = await decideIdentity(A.ctx, c1.id, { decision: "REJECTED", confirmedViewing: true, note: "CPF do documento não é o da cliente" });
    expect(rej).toMatchObject({ decision: "REJECTED", completed: false });
    const signer = await db.signatureSigner.findFirstOrThrow({ where: { requestId: created.id } });
    expect(signer).toMatchObject({ status: "PENDING", signedAt: null, typedName: null, codeVerifiedHash: null, tokenUsedAt: null });
    const rejected = await db.signatureEvent.findFirstOrThrow({ where: { requestId: created.id, type: "IDENTITY_REJECTED" } });
    expect(rejected.data).toMatchObject({ signatureVoided: true, reviewedByPerson: true });
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("PENDING");
    expect((await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: c1.id } })).retainUntil.getTime() - Date.now()).toBeLessThan(31 * 86_400_000);

    // link antigo morto; link novo no e-mail (nenhum envio real: interceptado)
    expect((await openPublicLink(token1, meta())).state).toBe("invalid");
    const token2 = linkOf(email);
    expect(token2).not.toBe(token1);
    const v2 = await openPublicLink(token2, meta());
    expect(v2).toMatchObject({ state: "ready", identity: { submitted: false } });

    ocrText = DOC_MARIA;
    await upload(token2);
    await signNow(token2, "Maria da Silva", email);
    const c2 = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id, attempt: 2 } });
    expect(c2.ocrStatus).toBe("MATCH");
    expect((await decideIdentity(A.ctx, c2.id, { decision: "APPROVED", confirmedViewing: true })).completed).toBe(true);
    const events = await db.signatureEvent.findMany({ where: { requestId: created.id }, orderBy: { at: "asc" } });
    expect(verifyChain(events)).toBe(true);
    // o certificado só lista a identidade aprovada (envio 2)
    expect((await getPublicVerification(created.id, meta()))!.events.map((e) => e.type)).not.toContain("IDENTITY_REJECTED");
  });

  it("2 signatários: só conclui quando os dois assinaram E os dois foram aprovados (qualquer ordem)", async () => {
    const em = "maria.dois@example.test";
    const ej = "joao.dois@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: em, cpf: CPF_MARIA }, { name: "João Pereira", channel: "EMAIL", email: ej, cpf: CPF_JOAO }] });
    ocrText = DOC_MARIA;
    await upload(linkOf(em));
    ocrText = DOC_JOAO;
    await upload(linkOf(ej));
    const checks = await db.signatureIdentityCheck.findMany({ where: { requestId: created.id }, include: { signer: true } });
    expect(checks.every((c) => c.ocrStatus === "MATCH")).toBe(true);
    const maria = checks.find((c) => c.signer.name === "Maria da Silva")!;
    const joao = checks.find((c) => c.signer.name === "João Pereira")!;

    // João já aprovado ANTES de assinar: ao assinar o último, conclui na hora
    await decideIdentity(A.ctx, joao.id, { decision: "APPROVED", confirmedViewing: true });
    expect((await signNow(linkOf(em), "Maria da Silva", em)).completed).toBe(false); // Maria assinou, falta aprovar a dela e João assinar
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("PENDING");
    expect((await decideIdentity(A.ctx, maria.id, { decision: "APPROVED", confirmedViewing: true })).completed).toBe(false); // João ainda não assinou
    expect(await openPublicLink(linkOf(em), meta())).toMatchObject({ state: "signed", awaitingReview: false }); // a dela já foi aprovada: falta só o João
    expect((await signNow(linkOf(ej), "João Pereira", ej)).completed).toBe(true); // último a assinar, tudo aprovado
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("SIGNED");
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: created.id } })).finalDocumentId).toBeTruthy();
  });

  it("validação do envio: tipo real, tamanho, dimensões, campos obrigatórios, aviso aceito e pedido que não exige documento", async () => {
    const email = "maria.valida@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token = linkOf(email);
    const m = meta();
    await expect(upload(token, imgs(), false, m)).rejects.toThrow(/aviso/);
    await expect(upload(token, imgs(false), true, m)).rejects.toThrow(/selfie/);
    await expect(upload(token, [{ kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/frente/);
    await expect(upload(token, [{ kind: "FRONT", buffer: Buffer.from("GIF89a....") }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/JPEG ou PNG/);
    await expect(upload(token, [{ kind: "FRONT", buffer: Buffer.from("<html><script>1</script></html>") }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/JPEG ou PNG/);
    await expect(upload(token, [{ kind: "FRONT", buffer: Buffer.from("%PDF-1.7 fake") }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/JPEG ou PNG/);
    await expect(upload(token, [{ kind: "FRONT", buffer: Buffer.concat([pngImage(), Buffer.alloc(3 * 1024 * 1024)]) }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/até 3 MB/);
    await expect(upload(token, [{ kind: "FRONT", buffer: pngImage(200, 200) }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/pequena/);
    await expect(upload(token, [{ kind: "FRONT", buffer: pngImage() }, { kind: "FRONT", buffer: pngImage(640, 520, 9) }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/inválido/);
    await expect(upload(token, [{ kind: "PASSPORT", buffer: pngImage() }, { kind: "FRONT", buffer: pngImage() }, { kind: "SELFIE", buffer: jpegImage() }], true, m)).rejects.toThrow(/inválido/);
    await expect(submitIdentity("x".repeat(43), { accepted: true, files: imgs() }, m)).rejects.toThrow(/não é mais válido/);
    expect(await db.signatureIdentityCheck.count({ where: { requestId: created.id } })).toBe(0);
    expect(await db.signatureEvent.count({ where: { requestId: created.id, type: "IDENTITY_SUBMITTED" } })).toBe(0);

    // pedido comum (sem exigir documento): endpoint recusa
    const plain = await mk({ requireIdentity: false, signers: [{ name: "Maria da Silva", channel: "EMAIL", email: "maria.plain@example.test" }] });
    await expect(upload(linkOf("maria.plain@example.test"))).rejects.toThrow(/não pede documento/);
    expect(await db.signatureIdentityCheck.count({ where: { requestId: plain.id } })).toBe(0);
    // e a página pública não mostra a etapa
    expect((await openPublicLink(linkOf("maria.plain@example.test"), meta())).identity).toBeUndefined();
  });

  it("OCR indisponível: guarda para revisão humana (nunca aprova sozinho); reenvio antes da revisão substitui e apaga o anterior", async () => {
    const email = "maria.ocroff@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token = linkOf(email);
    ocrStatus = "UNAVAILABLE";
    await upload(token);
    const first = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id }, include: { files: true } });
    expect(first).toMatchObject({ ocrStatus: "UNAVAILABLE", decision: "PENDING" });
    const firstKeys = first.files.map((f) => f.storageKey);
    ocrStatus = "EXTRACTED";
    await upload(token);
    const all = await db.signatureIdentityCheck.findMany({ where: { requestId: created.id }, orderBy: { attempt: "asc" }, include: { files: true } });
    expect(all.map((c) => [c.attempt, c.decision])).toEqual([[1, "SUPERSEDED"], [2, "PENDING"]]);
    expect(all[0]!.files.every((f) => f.purgedAt)).toBe(true);
    for (const k of firstKeys) await expect(readFile(`${process.env.STORAGE_DIR}/${k}`)).rejects.toThrow(); // arquivo antigo apagado do disco
    const review = await getIdentityReview(A.ctx, created.id);
    expect(review.signers[0]!.checks).toHaveLength(1); // a substituída não aparece
    await expect(decideIdentity(A.ctx, first.id, { decision: "APPROVED", confirmedViewing: true })).rejects.toBeInstanceOf(ConflictError);
  });

  it("selfie guiada: o relatório facial (prova de vida e semelhança) é guardado como indício, aparece na revisão e na trilha, e não decide nada", async () => {
    const email = "maria.face@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token = linkOf(email);
    const face = { engine: "human-3.3.6", liveness: "PASSED" as const, challenges: ["TURN", "BLINK"] as ("TURN" | "BLINK")[], realScore: 88, liveScore: 74, matchScore: 41 };
    await submitIdentity(token, { accepted: true, files: imgs(), face }, meta());
    const check = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id } });
    expect(check).toMatchObject({ faceLiveness: "PASSED", faceChallenges: "TURN,BLINK", faceRealScore: 88, faceLiveScore: 74, faceMatchScore: 41, faceEngine: "human-3.3.6", decision: "PENDING" });
    const review = await getIdentityReview(A.ctx, created.id);
    expect(review.signers[0]!.checks[0]!.face).toEqual({ liveness: "PASSED", challenges: ["TURN", "BLINK"], realScore: 88, liveScore: 74, matchScore: 41, engine: "human-3.3.6" });
    const ev = await db.signatureEvent.findFirstOrThrow({ where: { requestId: created.id, type: "IDENTITY_SUBMITTED" } });
    expect((ev.data as { face: { matchScore: number; source: string } }).face).toMatchObject({ matchScore: 41, source: "browser" });
    // semelhança baixa não reprova sozinha: continua aguardando a pessoa do escritório
    expect(check.decision).toBe("PENDING");

    // reenvio sem relatório (foto da galeria): sem câmera guiada
    await submitIdentity(token, { accepted: true, files: imgs() }, meta());
    const second = await getIdentityReview(A.ctx, created.id);
    expect(second.signers[0]!.checks[0]!.face).toMatchObject({ liveness: "SKIPPED", matchScore: null, challenges: [] });
  });
  it("limite de envios por link (antiabuso do OCR)", async () => {
    const email = "maria.rate@example.test";
    await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    const token = linkOf(email);
    const m = meta();
    let blocked = false;
    for (let i = 0; i < 40 && !blocked; i++) {
      try { await upload(token, imgs(), true, m); } catch (e) { blocked = /Muitos envios|Limite de envios/.test((e as Error).message); if (!blocked) throw e; }
    }
    expect(blocked).toBe(true);
  });

  it("isolamento e permissão: outro escritório e perfil só-leitura não veem, abrem, decidem nem apagam", async () => {
    const email = "maria.iso@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    await upload(linkOf(email));
    const check = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id }, include: { files: true } });
    const fileId = check.files[0]!.id;
    await expect(getIdentityReview(B.ctx, created.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(readIdentityFile(B.ctx, fileId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(decideIdentity(B.ctx, check.id, { decision: "APPROVED", confirmedViewing: true })).rejects.toBeInstanceOf(NotFoundError);
    await expect(purgeIdentityFiles(B.ctx, check.id)).rejects.toBeInstanceOf(NotFoundError);
    for (const call of [() => getIdentityReview(reader.ctx, created.id), () => readIdentityFile(reader.ctx, fileId), () => decideIdentity(reader.ctx, check.id, { decision: "APPROVED", confirmedViewing: true }), () => purgeIdentityFiles(reader.ctx, check.id)]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: check.id } })).decision).toBe("PENDING");
    // dono do escritório A abre; vai para a auditoria; o conteúdo bate com o hash
    const opened = await readIdentityFile(A.ctx, fileId);
    expect(sha256Hex(opened.buffer)).toBe(check.files[0]!.sha256);
    expect(opened.mime).toBe("image/png");
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, resourceId: fileId, action: "signature.identity_viewed", userId: A.owner.id } })).toBe(1);
    // arquivo corrompido no disco: não é exibido
    const tamper = `${process.env.STORAGE_DIR}/${check.files[1]!.storageKey}`;
    await writeFile(tamper, "v1.AAAA.AAAA.AAAA");
    await expect(readIdentityFile(A.ctx, check.files[1]!.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("LGPD: apagar imagens a pedido mantém resultado, decisão e hashes; retenção por prazo apaga sozinha; evento e auditoria registrados", async () => {
    const email = "maria.lgpd@example.test";
    const created = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email, cpf: CPF_MARIA }] });
    await upload(linkOf(email));
    await signNow(linkOf(email), "Maria da Silva", email);
    const check = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: created.id }, include: { files: true } });
    await decideIdentity(A.ctx, check.id, { decision: "APPROVED", confirmedViewing: true });
    // dentro do prazo: a rotina não apaga
    await purgeExpiredIdentity(new Date(Date.now() + 30 * 86_400_000));
    expect((await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: check.id } })).purgedAt).toBeNull();
    await purgeIdentityFiles(A.ctx, check.id);
    const after = await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: check.id }, include: { files: true } });
    expect(after.purgedAt).toBeTruthy();
    expect(after).toMatchObject({ decision: "APPROVED", ocrStatus: "MATCH" });
    expect(after.files.every((f) => f.purgedAt && f.sha256.length === 64)).toBe(true);
    for (const f of check.files) await expect(readFile(`${process.env.STORAGE_DIR}/${f.storageKey}`)).rejects.toThrow();
    await expect(readIdentityFile(A.ctx, check.files[0]!.id)).rejects.toThrow(/apagadas/);
    await expect(purgeIdentityFiles(A.ctx, check.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await db.signatureEvent.findFirstOrThrow({ where: { requestId: created.id, type: "IDENTITY_PURGED" } })).data).toMatchObject({ reason: "manual", checkId: check.id });
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, resourceId: created.id, action: "signature.identity_purged" } })).toBe(1);
    expect(verifyChain(await db.signatureEvent.findMany({ where: { requestId: created.id }, orderBy: { at: "asc" } }))).toBe(true);

    // prazo de retenção: depois de 366 dias a rotina apaga o que sobrou (aprovada de outro pedido)
    const e2 = "maria.lgpd2@example.test";
    const c2 = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: e2, cpf: CPF_MARIA }] });
    await upload(linkOf(e2));
    const k2 = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: c2.id }, include: { files: true } });
    await decideIdentity(A.ctx, k2.id, { decision: "APPROVED", confirmedViewing: true });
    const m = await runLegalosMaintenance(new Date(Date.now() + 366 * 86_400_000));
    expect(m.identityPurged).toBeGreaterThanOrEqual(1);
    expect((await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: k2.id } })).purgedAt).toBeTruthy();
    expect((await db.signatureEvent.findFirstOrThrow({ where: { requestId: c2.id, type: "IDENTITY_PURGED" } })).data).toMatchObject({ reason: "retention" });
  });

  it("sem revisão em pedido cancelado: imagens apagadas 30 dias depois; pedido assinado aguardando revisão não expira", async () => {
    const e1 = "maria.cancel@example.test";
    const c1 = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: e1, cpf: CPF_MARIA }] });
    await upload(linkOf(e1));
    const k1 = await db.signatureIdentityCheck.findFirstOrThrow({ where: { requestId: c1.id } });
    await db.signatureRequest.update({ where: { id: c1.id }, data: { status: "CANCELED", resolvedAt: new Date(Date.now() - 31 * 86_400_000) } });
    expect(await purgeExpiredIdentity()).toBeGreaterThanOrEqual(1);
    expect((await db.signatureIdentityCheck.findUniqueOrThrow({ where: { id: k1.id } })).purgedAt).toBeTruthy();
    await expect(decideIdentity(A.ctx, k1.id, { decision: "APPROVED", confirmedViewing: true })).rejects.toBeInstanceOf(ConflictError);

    const e2 = "maria.expira@example.test";
    const c2 = await mk({ signers: [{ name: "Maria da Silva", channel: "EMAIL", email: e2, cpf: CPF_MARIA }] });
    await upload(linkOf(e2));
    await signNow(linkOf(e2), "Maria da Silva", e2);
    await db.signatureRequest.update({ where: { id: c2.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    await expireDueRequests(new Date(), c2.id);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: c2.id } })).status).toBe("PENDING"); // aguardando a revisão, não expirou
    await approveAll(c2.id);
    expect((await db.signatureRequest.findUniqueOrThrow({ where: { id: c2.id } })).status).toBe("SIGNED");
  });

  it("OCR real (tesseract + poppler): documento renderizado com nome e CPF confere; outro CPF fica para revisão", async () => {
    const tools = await ocrTools();
    if (!tools.tesseract || !tools.pdf) return; // servidor sem OCR: coberto pelo teste de OCR indisponível
    const real = await vi.importActual<typeof import("@/lib/ocr/extract")>("@/lib/ocr/extract");
    const render = async (lines: string[]) => {
      const d = await PDFDocument.create();
      const page = d.addPage([700, 420]);
      lines.forEach((l, i) => page.drawText(l, { x: 40, y: 340 - i * 60, size: 30 }));
      const dir = await mkdtemp(path.join(os.tmpdir(), "id-ocr-"));
      try {
        await writeFile(path.join(dir, "d.pdf"), await d.save());
        await run("pdftoppm", ["-r", "150", "-png", "-singlefile", path.join(dir, "d.pdf"), path.join(dir, "out")]);
        return await readFile(path.join(dir, "out.png"));
      } finally { await rm(dir, { recursive: true, force: true }); }
    };
    const { evaluateOcr } = await import("@/lib/signatures/identity");
    const good = await real.extractText(await render(["NOME", "MARIA DA SILVA", `CPF ${CPF_MARIA}`]), "png");
    expect(good.status).toBe("EXTRACTED");
    expect(evaluateOcr(good, { name: "Maria da Silva", cpf: "52998224725" }).ocrStatus).toBe("MATCH");
    const other = await real.extractText(await render(["NOME", "MARIA DA SILVA", `CPF ${CPF_JOAO}`]), "png");
    expect(evaluateOcr(other, { name: "Maria da Silva", cpf: "52998224725" })).toMatchObject({ ocrStatus: "REVIEW", cpfMatch: false });
  }, 60_000);
});
