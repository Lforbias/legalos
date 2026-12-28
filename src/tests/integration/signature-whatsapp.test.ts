import { PDFDocument } from "pdf-lib";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { WhatsappApiError } from "@/lib/whatsapp/client";
import { uploadDocument } from "@/server/services/document.service";
import { createLegalosRequest, legalosCapabilities, reissueLinks, sendPublicCode } from "@/server/services/signature-legalos.service";
import { sendSignatureTest, whatsappSetup } from "@/server/services/signature-whatsapp.service";
import { makeOrgWithOwner } from "./helpers";

// Nunca envia nada de verdade: e-mail e WhatsApp são interceptados.
type Sent = { channel: string; to: string; text: string; template?: string; params?: string[]; otp?: string };
const sent: Sent[] = [];
const mode = { provider: "META" as "META" | "QR", failWith: null as null | WhatsappApiError, failTextOnly: false };
vi.mock("@/lib/mail/mailer", async (load) => ({
  ...(await load<typeof import("@/lib/mail/mailer")>()),
  getMailer: () => ({ name: "fake", delivers: true, send: async () => undefined }),
  sendMailSafe: async (m: { to: string; text: string }) => { sent.push({ channel: "EMAIL", to: m.to, text: m.text }); return { delivered: true }; },
}));
vi.mock("@/server/services/whatsapp-transport", () => ({
  getTransport: async () => ({
    provider: mode.provider,
    accountId: "x",
    sendText: async (to: string, text: string) => { if (mode.failWith) throw mode.failWith; sent.push({ channel: "WHATSAPP", to, text }); return "wa-text"; },
    ...(mode.provider === "META" ? { sendTemplate: async (to: string, t: { name: string; params: string[]; otp?: string }) => { if (mode.failWith && !mode.failTextOnly) throw mode.failWith; sent.push({ channel: "WHATSAPP", to, text: "", template: t.name, params: t.params, otp: t.otp }); return "wa-tpl"; } } : {}),
  }),
}));

async function pdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 400]).drawText("Procuração");
  return Buffer.from(await d.save());
}

describe("Assinatura LegalOS — WhatsApp guiado, modelos e alternativa por e-mail", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId: string;
  let docId: string;
  let accountId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("wa-sig");
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Maria da Silva", type: "PERSON" } })).id;
    docId = (await uploadDocument(A.ctx, { clientId }, { name: "procuracao.pdf", buffer: await pdf() })).id;
  });
  afterEach(() => { sent.length = 0; mode.provider = "META"; mode.failWith = null; mode.failTextOnly = false; });

  const mk = (signer: Record<string, unknown>) => createLegalosRequest(A.ctx, { title: "Procuração", clientId, documentId: docId, signers: [{ name: "Maria da Silva", ...signer }] });
  const setAccount = async (data: Record<string, unknown>) => {
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    accountId = (await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Escritório", provider: "META", phoneNumberId: `${Math.floor(Math.random() * 1e9)}`, wabaId: "waba1", tokenEnc: "x", enabled: true, ...data } })).id;
  };
  const tpl = (name: string, status: string, variableCount: number) => db.whatsappTemplate.upsert({
    where: { organizationId_name_language: { organizationId: A.org.id, name, language: "pt_BR" } },
    create: { organizationId: A.org.id, name, language: "pt_BR", status, body: "x", variableCount }, update: { status },
  });

  it("estado da configuração: sem conta, desligado, QR desconectado e Meta com modelos", async () => {
    expect((await whatsappSetup(A.org.id)).state).toBe("none");
    await setAccount({ enabled: false });
    expect((await whatsappSetup(A.org.id)).state).toBe("disabled");
    await setAccount({ provider: "QR", phoneNumberId: null, tokenEnc: null, qrState: "DISCONNECTED", riskAckAt: new Date(), riskAckById: A.owner.id });
    const qr = await whatsappSetup(A.org.id);
    expect(qr).toMatchObject({ state: "qr_disconnected", connected: false });
    await expect(mk({ channel: "WHATSAPP", phone: "11987654321" })).rejects.toThrow(/QR-Code\) está desconectado/);
    await setAccount({});
    const meta = await whatsappSetup(A.org.id);
    expect(meta).toMatchObject({ state: "ready", provider: "META", connected: true, templatesReady: false, templates: { link: "missing", code: "missing" } });
    expect((await legalosCapabilities(A.ctx)).whatsapp).toBe(true);
    await tpl("legalos_assinatura_link", "PENDING", 3);
    await tpl("legalos_assinatura_codigo", "APPROVED", 1);
    expect((await whatsappSetup(A.org.id)).templates).toEqual({ link: "pending", code: "approved" });
    await tpl("legalos_assinatura_link", "APPROVED", 3);
    expect((await whatsappSetup(A.org.id)).templatesReady).toBe(true);
  });

  it("Meta com modelos aprovados: link e código saem por modelo (código também no botão)", async () => {
    await setAccount({});
    await tpl("legalos_assinatura_link", "APPROVED", 3);
    await tpl("legalos_assinatura_codigo", "APPROVED", 1);
    const c = await mk({ channel: "WHATSAPP", phone: "(11) 98765-4321" });
    expect(c.sentTo).toBe(1);
    expect(c.notes).toEqual([]);
    const link = sent.find((m) => m.template === "legalos_assinatura_link")!;
    expect(link.to).toBe("5511987654321");
    expect(link.params![0]).toBe("Maria da Silva");
    expect(link.params![1]).toBe("Procuração");
    expect(link.params![2]).toMatch(/\/assinar\/[A-Za-z0-9_-]{43}$/);
    expect(sent.some((m) => m.channel === "WHATSAPP" && m.text)).toBe(false);
    const token = /\/assinar\/([A-Za-z0-9_-]{43})/.exec(link.params![2]!)![1]!;
    sent.length = 0;
    const r = await sendPublicCode(token, { ipAddress: "10.77.0.1", userAgent: "t", correlationId: "t" });
    expect(r.channelHint).toMatch(/WhatsApp/);
    const code = sent.find((m) => m.template === "legalos_assinatura_codigo")!;
    expect(code.params).toHaveLength(1);
    expect(code.params![0]).toMatch(/^\d{6}$/);
    expect(code.otp).toBe(code.params![0]);
  });

  it("Meta sem modelo aprovado: tenta texto; se a Meta recusar por janela de 24 h, o e-mail assume e o escritório recebe o motivo", async () => {
    await setAccount({});
    await db.whatsappTemplate.deleteMany({ where: { organizationId: A.org.id } });
    mode.failWith = new WhatsappApiError("A Meta recusou a operação: Re-engagement", 400, false, 131047);
    const c = await mk({ channel: "WHATSAPP", phone: "11987654321", email: "maria.fallback@example.test" });
    expect(c.sentTo).toBe(1);
    expect(c.links).toEqual([]);
    expect(c.notes[0]).toMatch(/Maria da Silva: o WhatsApp falhou e o link seguiu por e-mail.*modelo de mensagem aprovado/);
    const mail = sent.find((m) => m.channel === "EMAIL")!;
    expect(mail.to).toBe("maria.fallback@example.test");
    const ev = await db.signatureEvent.findFirst({ where: { requestId: c.id, type: "SENT" } });
    expect(ev?.data).toMatchObject({ channel: "WHATSAPP", delivered: true, via: "EMAIL", fellBack: true });
    // o código também segue por e-mail e a página avisa o canal real
    const token = /\/assinar\/([A-Za-z0-9_-]{43})/.exec(mail.text)![1]!;
    sent.length = 0;
    const r = await sendPublicCode(token, { ipAddress: "10.77.0.2", userAgent: "t", correlationId: "t" });
    expect(r.channelHint).toMatch(/^e-mail/);
    expect(sent.find((m) => m.channel === "EMAIL")!.text).toMatch(/: \d{6}\n/);
  });

  it("número sem WhatsApp e sem e-mail: não entrega, devolve o link para repassar e explica o motivo", async () => {
    await setAccount({});
    mode.failWith = new WhatsappApiError("x", 400, false, 131026);
    const c = await mk({ channel: "WHATSAPP", phone: "11911112222" });
    expect(c.sentTo).toBe(0);
    expect(c.links).toHaveLength(1);
    expect(c.notes[0]).toMatch(/não recebe mensagens pelo WhatsApp/);
    expect(sent.some((m) => m.channel === "EMAIL")).toBe(false);
  });

  it("reenviar por WhatsApp: signatário de e-mail com celular recebe o link novo pelo WhatsApp (o anterior deixa de valer); sem celular ou sem WhatsApp conectado, recusa com o motivo", async () => {
    await setAccount({});
    const withPhone = await mk({ channel: "EMAIL", email: "maria.wa@example.test", phone: "11987654321" });
    const noPhone = await mk({ channel: "EMAIL", email: "sem.celular@example.test" });
    sent.length = 0;
    const out = await reissueLinks(A.ctx, withPhone.id, undefined, new Date(), "WHATSAPP");
    expect(out.sent).toBe(1);
    expect(sent.filter((m) => m.channel === "EMAIL")).toHaveLength(0);
    const wa = sent.filter((m) => m.channel === "WHATSAPP");
    expect(wa).toHaveLength(1);
    expect(wa[0]!.to).toBe("5511987654321");
    expect(wa[0]!.text + (wa[0]!.params ?? []).join(" ")).toMatch(/\/assinar\/[A-Za-z0-9_-]{43}/);

    await expect(reissueLinks(A.ctx, noPhone.id, undefined, new Date(), "WHATSAPP")).rejects.toThrow(/celular válido/);
    await setAccount({ enabled: false });
    await expect(reissueLinks(A.ctx, withPhone.id, undefined, new Date(), "WHATSAPP")).rejects.toThrow(/não está conectado/);
    // sem escolher WhatsApp, o reenvio continua indo pelo canal cadastrado (e-mail)
    sent.length = 0;
    await reissueLinks(A.ctx, withPhone.id);
    expect(sent.map((m) => m.channel)).toEqual(["EMAIL"]);
  });

  it("mensagem de teste: vai ao celular informado, sem link real, e traduz recusas", async () => {
    await setAccount({});
    await tpl("legalos_assinatura_link", "APPROVED", 3);
    const ok = await sendSignatureTest(A.ctx, "(11) 98765-4321");
    expect(ok).toEqual({ via: "template", to: "5511987654321" });
    expect(sent[0]!.params![2]).toContain("exemplo.invalid");
    expect(sent[0]!.params![2]).not.toMatch(/\/assinar\/[A-Za-z0-9_-]{43}/);
    await expect(sendSignatureTest(A.ctx, "123")).rejects.toThrow(/celular com DDD/);
    mode.failWith = new WhatsappApiError("x", 400, false, 131030);
    await expect(sendSignatureTest(A.ctx, "11987654321")).rejects.toThrow(/lista de destinatários permitidos/);
    // QR: texto livre
    await setAccount({ provider: "QR", phoneNumberId: null, tokenEnc: null, qrState: "CONNECTED", riskAckAt: new Date(), riskAckById: A.owner.id });
    mode.failWith = null; mode.provider = "QR"; sent.length = 0;
    expect((await sendSignatureTest(A.ctx, "11987654321")).via).toBe("text");
    expect(sent[0]!.text).toMatch(/Teste de assinatura/);
    await setAccount({ enabled: false });
    await expect(sendSignatureTest(A.ctx, "11987654321")).rejects.toThrow(/desligado/);
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
    await expect(sendSignatureTest(A.ctx, "11987654321")).rejects.toThrow(/ainda não foi conectado/);
    void accountId;
  });
});
