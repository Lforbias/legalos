import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { assinaAiStatus, connectAssinaAi, disconnectAssinaAi, handleAssinaAiWebhook, resendViaAssinaAi, runAssinaAiSync, saveSignedDocumentNow, sendViaAssinaAi, signedPdfLink, syncSignatureNow } from "@/server/services/assinaai.service";
import { resolveSignature } from "@/server/services/signature.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const KEY = "sk_live_TESTKEY1234";
const SECRET = "segredo-do-webhook-xyz";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

type Req = { method: string; path: string; headers: http.IncomingHttpHeaders; body: unknown };
const calls: Req[] = [];
const envelopes = new Map<string, { status: string; recipientStatus: string }>();
let webhookUrl = "";
let seq = 0;
let fakePort = 0;
/** Endereço de download que a "API" devolve por envelope (padrão: um host que o LegalOS não aceita). */
const downloadUrls = new Map<string, string>();
const FILE_MODES = new Set(["ok", "notpdf", "big", "redir-bad", "redir-ok"]);

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const path = (req.url ?? "").replace(/^\/api/, "");
    calls.push({ method: req.method ?? "", path, headers: req.headers, body });
    const fm = path.match(/^\/files\/([a-z-]+)\/([0-9a-f]{24})\.pdf$/);
    if (fm && FILE_MODES.has(fm[1]!)) { // link pré-assinado do arquivo: não pede chave
      const [, mode, id] = fm;
      if (mode === "notpdf") { res.writeHead(200, { "Content-Type": "application/pdf" }); return res.end("<html>erro</html>"); }
      if (mode === "big") { res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": String(9 * 1024 * 1024) }); return res.end(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(9 * 1024 * 1024)])); }
      if (mode === "redir-bad") { res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" }); return res.end(); }
      if (mode === "redir-ok") { res.writeHead(302, { Location: `/files/ok/${id}.pdf` }); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/pdf" });
      return res.end(Buffer.concat([PDF, Buffer.from(`\n%assinado ${id}`)]));
    }
    const send = (code: number, data?: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(data === undefined ? "" : JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { status: 401, code: "INVALID_API_KEY", message: "Chave de API inválida ou revogada." });
    if (req.method === "GET" && path === "/v1/account") return send(200, { planName: "Profissional", documentsAvailable: 18, credits: 0 });
    if (req.method === "POST" && path === "/v1/webhooks") { webhookUrl = (body as { url: string }).url; return send(201, { id: "wh0123456789abcdef0123456", url: webhookUrl, eventType: "ALL_EVENTS", secret: SECRET }); }
    if (req.method === "DELETE" && path.startsWith("/v1/webhooks/")) return send(204);
    if (req.method === "POST" && path === "/v1/envelopes") {
      const b = body as { envelope: { documentSendConfig: { documentName: string } } };
      if (b.envelope.documentSendConfig.documentName.includes("SEM SALDO")) return send(422, { status: 422, code: "BUSINESS_RULE_VIOLATION", message: "Você não tem saldo ou créditos suficiente." });
      const id = (++seq).toString(16).padStart(24, "0");
      envelopes.set(id, { status: "SENT_FOR_SIGNATURE", recipientStatus: "PENDING" });
      return send(201, { id, status: "SENT_FOR_SIGNATURE", signatures: [{ recipient: { id: `00000000-0000-4000-8000-${id.slice(-12)}`, status: "PENDING" } }] });
    }
    let m = path.match(/^\/v1\/envelopes\/([0-9a-f]{24})$/);
    if (req.method === "GET" && m) { const e = envelopes.get(m[1]!); return e ? send(200, { id: m[1], status: e.status, signatures: [{ recipient: { id: "r1", status: e.recipientStatus } }] }) : send(404, { code: "NOT_FOUND", message: "x" }); }
    m = path.match(/^\/v1\/envelopes\/([0-9a-f]{24})\/download$/);
    if (req.method === "GET" && m) return send(200, [{ name: "doc.pdf", signed: true, url: downloadUrls.get(m[1]!) ?? `https://arquivos.assinaai.test/${m[1]}/assinado.pdf?sig=abc` }]);
    if (req.method === "POST" && path.startsWith("/v1/envelopes/resend-signer-link/")) return send(200);
    m = path.match(/^\/v1\/envelopes\/soft-delete\/([0-9a-f]{24})$/);
    if (req.method === "DELETE" && m) { const e = envelopes.get(m[1]!); if (e) { e.status = "DELETED"; e.recipientStatus = "DELETED"; } return res.writeHead(200, { "Content-Type": "text/plain" }), res.end("Ok"); }
    return send(404, { code: "ENDPOINT_NOT_FOUND", message: "x" });
  });
});

const hook = (token: string, payload: object, secret = SECRET) => {
  const raw = Buffer.from(JSON.stringify(payload));
  return handleAssinaAiWebhook(token, raw, createHmac("sha256", secret).update(raw).digest("base64"));
};
const saved = { ...process.env };

describe("Assina AI — integração de assinaturas", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let reader: Awaited<ReturnType<typeof addMember>>;
  let clientId: string;
  let caseId: string;
  let token = "";

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    fakePort = (server.address() as AddressInfo).port;
    Object.assign(process.env, { ASSINAAI_API_URL: `http://127.0.0.1:${fakePort}/api`, CERT_ENCRYPTION_KEY: randomBytes(32).toString("base64"), APP_URL: "https://app.teste.legalos" });
    A = await makeOrgWithOwner("aa-a");
    B = await makeOrgWithOwner("aa-b");
    await db.role.create({ data: { organizationId: A.org.id, key: "SO_LEITURA_AA", name: "Só leitura", permissions: ["members:read", "clients:read", "cases:read", "documents:read"] } });
    reader = await addMember(A.org.id, "SO_LEITURA_AA", "aa-leitor");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria Assina AI", type: "PERSON" } })).id;
    caseId = (await db.case.create({ data: { organizationId: A.org.id, title: "Ação Maria", status: "ACTIVE" } })).id;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const input = (o: object = {}) => ({ title: "Procuração ad judicia — Maria", kind: "PROCURACAO", signerName: "Maria da Silva", channel: "EMAIL", signerEmail: "maria@example.test", clientId, caseId, remindAfterHours: 24, ...o });
  const file = { name: "procuracao.pdf", buffer: PDF };
  const newRequest = async (o: object = {}) => (await sendViaAssinaAi(A.ctx, input(o), file)).id;
  const row = (id: string) => db.signatureRequest.findUniqueOrThrow({ where: { id } });

  it("conectar: confere a chave, cadastra o webhook e guarda tudo cifrado", async () => {
    await expect(connectAssinaAi(A.ctx, "chave-errada")).rejects.toBeInstanceOf(ValidationError);
    await expect(connectAssinaAi(A.ctx, "sk_live_OUTRACHAVE99")).rejects.toThrow(/recusada ou revogada/);
    await expect(connectAssinaAi(reader.ctx, KEY)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await assinaAiStatus(A.ctx)).connected).toBe(false);

    const r = await connectAssinaAi(A.ctx, KEY);
    expect(r.webhookRegistered).toBe(true);
    const acc = await db.signatureProviderAccount.findFirstOrThrow({ where: { organizationId: A.org.id } });
    expect(acc.apiKeyEnc).not.toContain(KEY);
    expect(acc.webhookSecretEnc).not.toContain(SECRET);
    expect(acc.keyHint).toBe("sk_live_…1234");
    expect(webhookUrl).toBe(`https://app.teste.legalos/api/webhooks/assinaai/${acc.webhookToken}`);
    token = acc.webhookToken;
    expect(await assinaAiStatus(A.ctx)).toMatchObject({ connected: true, planName: "Profissional", webhookActive: true });
    expect(await assinaAiStatus(reader.ctx)).toMatchObject({ connected: true });
    expect((await assinaAiStatus(B.ctx)).connected).toBe(false);
  });

  it("enviar: cria o envelope no Assina AI e o pedido pendente no LegalOS", async () => {
    const id = await newRequest();
    const r = await row(id);
    expect(r).toMatchObject({ provider: "ASSINA_AI", status: "PENDING", signerEmail: "maria@example.test", signerPhone: null, caseId, clientId });
    expect(r.externalId).toMatch(/^[0-9a-f]{24}$/);
    expect(r.externalRecipientId).toBeTruthy();
    const sent = calls.filter((c) => c.method === "POST" && c.path === "/v1/envelopes").at(-1)!;
    expect(sent.headers["idempotency-key"]).toBe(id);
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    const body = sent.body as { fileName: string; fileBase64: string; envelope: { signatures: { recipient: Record<string, unknown> }[] } };
    expect(Buffer.from(body.fileBase64, "base64").equals(PDF)).toBe(true);
    expect(body.envelope.signatures[0]!.recipient).toMatchObject({ name: "Maria da Silva", email: "maria@example.test", senderType: "EMAIL" });
    expect(await db.caseEvent.count({ where: { caseId, kind: "SIGNATURE_SENT", title: { contains: "Assina AI" } } })).toBeGreaterThan(0);
  });

  it("enviar por WhatsApp e recusar entradas ruins sem gravar nada", async () => {
    const wa = await newRequest({ title: "Contrato por zap", channel: "WHATSAPP", signerPhone: "+55 (71) 98888-7777", signerEmail: undefined });
    expect(await row(wa)).toMatchObject({ signerEmail: null, signerPhone: "+55 (71) 98888-7777" });
    expect((calls.filter((c) => c.path === "/v1/envelopes").at(-1)!.body as { envelope: { signatures: { recipient: { phone: string } }[] } }).envelope.signatures[0]!.recipient.phone).toBe("71988887777");

    const before = await db.signatureRequest.count({ where: { organizationId: A.org.id } });
    await expect(sendViaAssinaAi(A.ctx, input({ signerEmail: "" }), file)).rejects.toThrow(/e-mail/i);
    await expect(sendViaAssinaAi(A.ctx, input({ channel: "WHATSAPP", signerPhone: "123" }), file)).rejects.toThrow(/celular/i);
    await expect(sendViaAssinaAi(A.ctx, input({ clientId: undefined, caseId: undefined }), file)).rejects.toThrow(/cliente ou o processo/);
    await expect(sendViaAssinaAi(A.ctx, input(), { name: "x.pdf", buffer: Buffer.from("não é pdf") })).rejects.toThrow(/PDF/);
    await expect(sendViaAssinaAi(A.ctx, input(), { name: "x.pdf", buffer: Buffer.alloc(0) })).rejects.toBeInstanceOf(ValidationError);
    await expect(sendViaAssinaAi(A.ctx, input({ title: "SEM SALDO" }), file)).rejects.toThrow(/saldo/);
    await expect(sendViaAssinaAi(reader.ctx, input(), file)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(sendViaAssinaAi(B.ctx, input(), file)).rejects.toThrow(/não encontrado/); // processo de outro escritório
    const caseB = (await db.case.create({ data: { organizationId: B.org.id, title: "Processo B", status: "ACTIVE" } })).id;
    await expect(sendViaAssinaAi(B.ctx, input({ clientId: undefined, caseId: caseB }), file)).rejects.toThrow(/Conecte o Assina AI/); // outro escritório não usa a conta
    expect(await db.signatureRequest.count({ where: { organizationId: A.org.id } })).toBe(before);
  });

  it("webhook: assinatura HMAC errada é recusada; a certa conclui o pedido uma única vez", async () => {
    const id = await newRequest({ title: "Procuração do webhook" });
    const envId = (await row(id)).externalId!;
    const payload = { eventType: "DOCUMENT_COMPLETED", envelopeId: envId, status: "COMPLETED", signatures: [{ recipient: { status: "SIGNED" } }] };

    expect((await hook(token, payload, "segredo-errado")).status).toBe(401);
    expect((await handleAssinaAiWebhook(token, Buffer.from(JSON.stringify(payload)), null)).status).toBe(401);
    expect((await hook("0".repeat(48), payload)).status).toBe(404);
    expect((await row(id)).status).toBe("PENDING");

    expect((await hook(token, { ...payload, eventType: "DOCUMENT_SIGNED", status: "PARTIALLY_SIGNED", signatures: [{ recipient: { status: "SIGNED" } }, { recipient: { status: "PENDING" } }] })).status).toBe(200);
    expect((await row(id)).status).toBe("PENDING"); // ainda falta gente

    expect((await hook(token, payload)).status).toBe(200);
    expect((await hook(token, payload)).status).toBe(200); // reentrega
    const r = await row(id);
    expect(r.status).toBe("SIGNED");
    expect(r.resolvedAt).toBeTruthy();
    expect(await db.caseEvent.count({ where: { caseId, kind: "SIGNATURE_RESULT", title: { contains: "Procuração do webhook" } } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "signature.signed", resourceId: id } })).toBe(1);
    expect((await db.signatureProviderAccount.findFirstOrThrow({ where: { organizationId: A.org.id } })).lastEventAt).toBeTruthy();
    expect((await hook(token, { eventType: "DOCUMENT_COMPLETED", envelopeId: "f".repeat(24), status: "COMPLETED" })).status).toBe(200); // envelope desconhecido: confirma e ignora
    expect((await handleAssinaAiWebhook(token, Buffer.from("isto não é json"), createHmac("sha256", SECRET).update("isto não é json").digest("base64"))).status).toBe(400);
  });

  it("o webhook de um escritório não mexe nos pedidos de outro", async () => {
    await connectAssinaAi(B.ctx, KEY);
    const tokenB = (await db.signatureProviderAccount.findFirstOrThrow({ where: { organizationId: B.org.id } })).webhookToken;
    expect(tokenB).not.toBe(token);
    const id = await newRequest({ title: "Só do escritório A" });
    await hook(tokenB, { eventType: "DOCUMENT_COMPLETED", envelopeId: (await row(id)).externalId!, status: "COMPLETED" });
    expect((await row(id)).status).toBe("PENDING");
    await disconnectAssinaAi(B.ctx);
    expect((await hook(tokenB, { envelopeId: "a".repeat(24), status: "COMPLETED" })).status).toBe(404);
  });

  it("cancelado no Assina AI vira cancelado aqui", async () => {
    const id = await newRequest({ title: "Cancelado lá" });
    await hook(token, { eventType: "DOCUMENT_SIGNED", envelopeId: (await row(id)).externalId!, status: "DELETED" });
    expect((await row(id)).status).toBe("CANCELED");
  });

  it("conferir agora e a rotina periódica pegam o que o webhook perdeu", async () => {
    const a = await newRequest({ title: "Perdido 1" });
    const b = await newRequest({ title: "Perdido 2" });
    const c = await newRequest({ title: "Ainda pendente" });
    envelopes.get((await row(a)).externalId!)!.status = "COMPLETED";
    envelopes.get((await row(b)).externalId!)!.status = "COMPLETED";
    expect(await syncSignatureNow(A.ctx, a)).toEqual({ outcome: "SIGNED" });
    expect((await row(a)).status).toBe("SIGNED");
    expect(await syncSignatureNow(A.ctx, c)).toEqual({ outcome: "PENDING" });
    const r = await runAssinaAiSync();
    expect(r.updated).toBeGreaterThanOrEqual(1);
    expect((await row(b)).status).toBe("SIGNED");
    expect((await row(c)).status).toBe("PENDING");
    await expect(syncSignatureNow(B.ctx, c)).rejects.toThrow(/não encontrado/i);
  });

  it("reenviar o link conta como cobrança; PDF assinado só depois de assinado", async () => {
    const id = await newRequest({ title: "Para reenviar" });
    const before = calls.length;
    await resendViaAssinaAi(A.ctx, id);
    const resend = calls.slice(before).find((c) => c.path.startsWith("/v1/envelopes/resend-signer-link/"))!;
    expect(resend.path).toBe(`/v1/envelopes/resend-signer-link/${(await row(id)).externalId}/${(await row(id)).externalRecipientId}`);
    expect(resend.body).toEqual({ senderType: "EMAIL", email: "maria@example.test" });
    const r = await row(id);
    expect(r.remindersCount).toBe(1);
    expect(r.lastReminderAt).toBeTruthy();
    await expect(signedPdfLink(A.ctx, id)).rejects.toThrow(/ainda não foi assinado/);
    await hook(token, { eventType: "DOCUMENT_COMPLETED", envelopeId: r.externalId!, status: "COMPLETED" });
    expect(await signedPdfLink(A.ctx, id)).toBe(`https://arquivos.assinaai.test/${r.externalId}/assinado.pdf?sig=abc`);
    await expect(signedPdfLink(B.ctx, id)).rejects.toThrow(/não encontrado/i);
    await expect(resendViaAssinaAi(A.ctx, id)).rejects.toThrow(/já foi encerrado/);
  });

  it("encerrar sem assinar aqui recolhe o envelope lá", async () => {
    const id = await newRequest({ title: "Desistência" });
    const envId = (await row(id)).externalId!;
    await resolveSignature(A.ctx, id, { outcome: "CANCELED" });
    expect(calls.some((c) => c.method === "DELETE" && c.path === `/v1/envelopes/soft-delete/${envId}`)).toBe(true);
    expect(envelopes.get(envId)!.status).toBe("DELETED");
  });

  describe("PDF assinado → pasta do cliente", () => {
    const signedPayload = (envId: string) => ({ eventType: "DOCUMENT_COMPLETED", envelopeId: envId, status: "COMPLETED", signatures: [{ recipient: { status: "SIGNED" } }] });
    const docsOf = (id: string) => db.document.findMany({ where: { organizationId: A.org.id, externalKey: `assinaai-signed:${id}` } });
    const fileUrl = (mode: string, envId: string) => `http://127.0.0.1:${fakePort}/files/${mode}/${envId}.pdf`;
    const failures = (id: string) => db.auditLog.count({ where: { action: "signature.signed_save_failed", resourceId: id } });

    it("webhook de assinatura baixa o PDF e guarda no processo e no cliente, uma única vez", async () => {
      await db.signatureProviderAccount.updateMany({ where: { organizationId: A.org.id }, data: { enabled: true } });
      if (!(await db.signatureProviderAccount.findFirst({ where: { organizationId: A.org.id } }))) { await connectAssinaAi(A.ctx, KEY); token = (await db.signatureProviderAccount.findFirstOrThrow({ where: { organizationId: A.org.id } })).webhookToken; }
      const id = await newRequest({ title: "Procuração da Maria" });
      const envId = (await row(id)).externalId!;
      downloadUrls.set(envId, fileUrl("ok", envId));
      expect((await hook(token, signedPayload(envId))).status).toBe(200);
      expect((await hook(token, signedPayload(envId))).status).toBe(200); // reentrega
      const docs = await docsOf(id);
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ name: "Procuração da Maria — assinado.pdf", mimeType: "application/pdf", category: "PROCURACAO", caseId, clientId });
      expect(docs[0]!.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(docs[0]!.description).toMatch(/Assinado eletronicamente/);
      expect(await db.documentVersion.count({ where: { documentId: docs[0]!.id } })).toBe(1);
      expect(await db.auditLog.count({ where: { action: "signature.signed_saved", resourceId: id } })).toBe(1);
      expect(await db.caseEvent.count({ where: { caseId, kind: "DOCUMENT_ADDED", title: { contains: "Procuração da Maria — assinado.pdf" } } })).toBe(1);
      expect(await failures(id)).toBe(0);
      // o mesmo conteúdo guardado por outro caminho (botão) não duplica
      expect(await saveSignedDocumentNow(A.ctx, id)).toMatchObject({ status: "already", documentId: docs[0]!.id });
      expect(await docsOf(id)).toHaveLength(1);
    });

    it("só baixa de hosts permitidos; falha de download não derruba o webhook e o botão tenta de novo", async () => {
      const id = await newRequest({ title: "Contrato bloqueado", kind: "CONTRATO" });
      const envId = (await row(id)).externalId!; // sem URL registrada: a "API" devolve um host que não é da Assina AI
      expect((await hook(token, signedPayload(envId))).status).toBe(200);
      expect((await row(id)).status).toBe("SIGNED");
      expect(await docsOf(id)).toHaveLength(0);
      expect(await failures(id)).toBe(1);
      await expect(saveSignedDocumentNow(A.ctx, id)).rejects.toThrow(/não permitido/);
      expect(await docsOf(id)).toHaveLength(0);

      downloadUrls.set(envId, fileUrl("notpdf", envId));
      await expect(saveSignedDocumentNow(A.ctx, id)).rejects.toThrow(/não é um PDF/);
      downloadUrls.set(envId, fileUrl("big", envId));
      await expect(saveSignedDocumentNow(A.ctx, id)).rejects.toThrow(/maior do que 8 MB/);
      downloadUrls.set(envId, fileUrl("redir-bad", envId)); // redirecionamento para fora da lista (SSRF)
      await expect(saveSignedDocumentNow(A.ctx, id)).rejects.toThrow(/não permitido/);
      expect(await docsOf(id)).toHaveLength(0);

      downloadUrls.set(envId, fileUrl("redir-ok", envId));
      await expect(saveSignedDocumentNow(reader.ctx, id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saveSignedDocumentNow(B.ctx, id)).rejects.toThrow(/não encontrado/i);
      expect(await saveSignedDocumentNow(A.ctx, id)).toMatchObject({ status: "saved" });
      const [doc] = await docsOf(id);
      expect(doc).toMatchObject({ name: "Contrato bloqueado — assinado.pdf", category: "CONTRATO", caseId, clientId });
      expect(await db.auditLog.count({ where: { action: "signature.signed_saved", resourceId: id, userId: A.ctx.userId } })).toBe(1);
    });

    it("pedido ainda pendente não guarda nada; a rotina periódica repassa o que falhou", async () => {
      const pend = await newRequest({ title: "Ainda não assinado" });
      await expect(saveSignedDocumentNow(A.ctx, pend)).rejects.toThrow(/ainda não foi assinado/);

      const id = await newRequest({ title: "Perdido no download" });
      const envId = (await row(id)).externalId!;
      expect((await hook(token, signedPayload(envId))).status).toBe(200); // download recusado (host não permitido)
      expect(await docsOf(id)).toHaveLength(0);
      downloadUrls.set(envId, fileUrl("ok", envId));
      const r = await runAssinaAiSync();
      expect(r.documentsSaved).toBeGreaterThanOrEqual(1);
      expect(await docsOf(id)).toHaveLength(1);
    });

    it("documento excluído de propósito não ressuscita com a reentrega; o botão refaz", async () => {
      const id = await newRequest({ title: "Excluído depois" });
      const envId = (await row(id)).externalId!;
      downloadUrls.set(envId, fileUrl("ok", envId));
      await hook(token, signedPayload(envId));
      const [doc] = await docsOf(id);
      await db.document.update({ where: { id: doc!.id }, data: { deletedAt: new Date() } });
      await hook(token, signedPayload(envId));
      await runAssinaAiSync();
      expect((await docsOf(id)).filter((d) => !d.deletedAt)).toHaveLength(0);
      expect(await saveSignedDocumentNow(A.ctx, id)).toMatchObject({ status: "saved" });
      expect((await db.document.findMany({ where: { organizationId: A.org.id, name: "Excluído depois — assinado.pdf", deletedAt: null } }))).toHaveLength(1);
    });

    it("pedido só do cliente (sem processo) guarda na pasta do cliente", async () => {
      const id = await newRequest({ title: "Declaração só cliente", kind: "DECLARACAO", caseId: undefined });
      const envId = (await row(id)).externalId!;
      downloadUrls.set(envId, fileUrl("ok", envId));
      await hook(token, signedPayload(envId));
      const [doc] = await docsOf(id);
      expect(doc).toMatchObject({ caseId: null, clientId, category: "OUTROS" });
    });
  });

  it("chave revogada: a rotina marca a conta com problema; desconectar apaga a conta", async () => {
    const id = await newRequest({ title: "Com chave que vai falhar" });
    const acc = await db.signatureProviderAccount.findFirstOrThrow({ where: { organizationId: A.org.id } });
    const { encryptSecret } = await import("@/lib/security/totp");
    await db.signatureProviderAccount.update({ where: { id: acc.id }, data: { apiKeyEnc: encryptSecret("sk_live_REVOGADA0000", Buffer.from(process.env.CERT_ENCRYPTION_KEY!, "base64")) } });
    await runAssinaAiSync();
    expect((await row(id)).status).toBe("PENDING");
    expect(await assinaAiStatus(A.ctx)).toMatchObject({ lastStatus: "ERROR" });
    await db.signatureProviderAccount.update({ where: { id: acc.id }, data: { apiKeyEnc: encryptSecret(KEY, Buffer.from(process.env.CERT_ENCRYPTION_KEY!, "base64")) } });
    await disconnectAssinaAi(A.ctx);
    expect((await assinaAiStatus(A.ctx)).connected).toBe(false);
    expect((await hook(token, { envelopeId: "a".repeat(24), status: "COMPLETED" })).status).toBe(404);
  });
});
