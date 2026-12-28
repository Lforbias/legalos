/** Sincronização e reciprocidade do WhatsApp (revisão de 24/12/2026): S-1, S-2, S-3, S-5, S-7, S-8, S-10, S-13, F-2, F-3, F-6, R-1. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { sealBytes } from "@/lib/security/pfx";
import { totpCode, totpStep } from "@/lib/security/totp";
import { setQrDriver } from "@/lib/whatsapp/qr";
import { fakeDriver, fakeQr } from "@/lib/whatsapp/qr/fake-driver";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { QrInbound } from "@/lib/whatsapp/qr/types";
import type { TenantContext } from "@/server/context";
import { CaseChatPanel } from "@/modules/whatsapp/case-chat-panel";
import { emitChatEvent } from "@/server/services/chat-workbench.service";
import { forwardMessage } from "@/server/services/chat-tools.service";
import { sendChecklistAction } from "@/modules/whatsapp/tools-actions";
import { saveChecklist } from "@/server/services/chat-tools.service";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { handleNoticeReply } from "@/server/services/notice-whatsapp.service";
import { sendSignatureWhatsapp } from "@/server/services/signature-whatsapp.service";
import { connectQr, startQrSession, stopQrSession } from "@/server/services/whatsapp-qr.service";
import { handleWebhook } from "@/server/services/whatsapp-webhook.service";
import { createLeadFromConversation } from "@/server/services/chat-links.service";
import { listConversationsAwaitingReply, openConversation, sendMessage, systemSendText } from "@/server/services/whatsapp.service";
import { APP_SECRET, inbound, startFakeWhatsapp, WA_TOKEN } from "./fake-whatsapp";
import { signBody } from "@/lib/whatsapp/signature";
import { addMember, META, makeOrgWithOwner } from "./helpers";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/session", () => ({ requireTenant: async () => ({ ctx: session.ctx }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/services/chat-workbench.service", async (load) => {
  const m = await load<typeof import("@/server/services/chat-workbench.service")>();
  return { ...m, emitChatEvent: vi.fn(m.emitChatEvent) };
});

const fake = startFakeWhatsapp();
const saved = { ...process.env };
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Math.floor((Date.now() - ms) / 1000) * 1000);
const msg = (id: string, chat: string, text: string, at = new Date(), fromMe = false): QrInbound => ({ id, chat, fromMe, name: fromMe ? null : "Contato", text, timestamp: at, media: null });

describe("WhatsApp: sincronização e reciprocidade", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accountId: string;
  let n = 0;
  const chat = () => `55719${String(90000000 + ++n)}`;
  const emit = (e: Parameters<typeof fakeQr.emit>[1]) => fakeQr.emit(accountId, e);
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 3; i++) await Promise.all([liveSessions.get(accountId)?.events, liveSessions.get(accountId)?.history]);
  };
  const conv = (waId: string) => db.whatsappConversation.findFirst({ where: { accountId, waId } });
  const reconnect = async () => {
    await stopQrSession(accountId, { logout: false });
    await startQrSession(accountId);
  };
  const MARK = "legalos.synced-until";
  const mark = () => db.whatsappQrAuth.findUnique({ where: { accountId_key: { accountId, key: MARK } } });
  /** Simula "a última conexão estável foi antes da queda": descarta a marca e volta a valer a última mensagem conhecida. */
  const restart = async () => {
    await stopQrSession(accountId, { logout: false });
    await db.whatsappQrAuth.deleteMany({ where: { accountId, key: MARK } });
    await startQrSession(accountId);
  };
  const live = async (m: QrInbound) => {
    emit({ type: "message", msg: m });
    await settle();
  };

  beforeAll(async () => {
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.WHATSAPP_QR_MIN_GAP_MS = "0";
    const url = await fake.start();
    Object.assign(process.env, { WHATSAPP_API_URL: url, WHATSAPP_APP_SECRET: APP_SECRET });
    setQrDriver(fakeDriver);
    fakeQr.reset();
    A = await makeOrgWithOwner("sync");
    session.ctx = A.ctx;
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    accountId = (await connectQr(A.ctx, { label: "Atendimento", riskAck: true })).id;
    emit({ type: "open", phone: "5571999990000" });
    await settle();
  });
  const orgs: string[] = [];
  afterAll(async () => {
    // Outros testes contam linhas de todo o banco: tira o que este arquivo criou.
    await db.whatsappAccount.deleteMany({ where: { organizationId: { in: [A.org.id, ...orgs] } } });
    await stopQrSession(accountId, { logout: false });
    setQrDriver(null);
    await fake.stop();
    process.env = { ...saved };
  });

  it("S-1: código de assinatura não entra no Chat, nem pelo eco imediato nem depois de reiniciar", async () => {
    const to = chat();
    for (const echo of ["history", "message"] as const) {
      fakeQr.state.echo = echo;
      const r = await sendSignatureWhatsapp(A.org.id, to, "code", { code: "123456" }, "Seu código de assinatura é 123456");
      expect(r.ok).toBe(true);
      await settle();
      expect(await conv(to)).toBeNull();
    }
    fakeQr.state.echo = null;
    const id = `FAKE${fakeQr.state.counter}`;
    await restart();
    emit({ type: "history", messages: [msg(id, to, "Seu código de assinatura é 123456", ago(1000), true)] });
    await settle();
    expect(await conv(to)).toBeNull();
    expect(await db.whatsappMessage.count({ where: { organizationId: A.org.id, body: { contains: "123456" } } })).toBe(0);
  });

  it("S-1: envio pelo Chat com eco imediato grava uma única mensagem, do atendente", async () => {
    const to = chat();
    await live(msg("E1", to, "oi", ago(5000)));
    const c = (await conv(to))!;
    for (const echo of ["history", "message"] as const) {
      fakeQr.state.echo = echo;
      const r = await sendMessage(A.ctx, c.id, "resposta");
      await settle();
      expect(await db.whatsappMessage.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ historical: false, authorId: A.ctx.userId, status: "SENT" });
    }
    fakeQr.state.echo = null;
    expect(await db.whatsappMessage.count({ where: { conversationId: c.id, direction: "OUT" } })).toBe(2);
  });

  it("S-2: recebida há mais de 24 h, com o sistema fora, conta como não lida e reabre; antiga continua histórico", async () => {
    const to = chat();
    await live(msg("B1", to, "primeira", ago(72 * HOUR)));
    await db.whatsappConversation.updateMany({ where: { accountId, waId: to }, data: { status: "CLOSED", serviceStatus: "CLOSED", closedAt: ago(71 * HOUR), unreadCount: 0 } });
    await db.whatsappMessage.updateMany({ where: { organizationId: A.org.id, createdAt: { gt: ago(72 * HOUR) } }, data: { createdAt: ago(73 * HOUR) } });
    await restart();
    emit({ type: "history", messages: [msg("B2", to, "urgente", ago(26 * HOUR)), msg("B0", to, "muito antiga", ago(500 * HOUR))] });
    await settle();
    expect(await conv(to)).toMatchObject({ status: "OPEN", unreadCount: 1 });
    const rows = await db.whatsappMessage.findMany({ where: { conversation: { waId: to, accountId }, direction: "IN" } });
    expect(Object.fromEntries(rows.map((r) => [r.body, r.historical]))).toEqual({ primeira: false, urgente: false, "muito antiga": true });
  });

  it("S-3/F-9: resposta pelo celular durante a queda tira de 'Sem resposta' e zera não lidas", async () => {
    const to = chat();
    await live(msg("C1", to, "pergunta", ago(3 * HOUR)));
    const c = (await conv(to))!;
    expect((await listConversationsAwaitingReply(A.ctx, { limit: 200 })).map((x) => x.id)).toContain(c.id);
    await restart();
    emit({ type: "history", messages: [msg("C2", to, "respondi pelo celular", ago(HOUR), true)] });
    await settle();
    expect((await listConversationsAwaitingReply(A.ctx, { limit: 200 })).map((x) => x.id)).not.toContain(c.id);
    expect(await conv(to)).toMatchObject({ unreadCount: 0, serviceStatus: "IN_SERVICE" });
  });

  it("S-9: recebida e resposta que chegam juntas na reconexão são aplicadas em ordem", async () => {
    const to = chat();
    await live(msg("D0", to, "antes", ago(2 * HOUR)));
    await restart();
    emit({ type: "history", messages: [msg("D2", to, "resposta", ago(HOUR / 2), true)] });
    emit({ type: "message", msg: msg("D1", to, "pergunta", ago(HOUR)) });
    await settle();
    expect(await conv(to)).toMatchObject({ status: "OPEN", unreadCount: 0 });
    expect((await listConversationsAwaitingReply(A.ctx, { limit: 200 })).map((x) => x.id)).not.toContain((await conv(to))!.id);
  });

  it("S-5/F-1: responder pelo celular zera não lidas", async () => {
    const to = chat();
    await live(msg("F1", to, "a", ago(3000)));
    await live(msg("F2", to, "b", ago(2000)));
    expect((await conv(to))!.unreadCount).toBe(2);
    await live(msg("F3", to, "resposta", ago(1000), true));
    expect((await conv(to))!.unreadCount).toBe(0);
  });

  it("S-5/F-1: ler no celular, sem responder, baixa as não lidas", async () => {
    const to = chat();
    await live(msg("G1", to, "a", ago(3000)));
    await live(msg("G2", to, "b", ago(2000)));
    emit({ type: "read", chat: to, id: "G1" });
    await settle();
    expect((await conv(to))!.unreadCount).toBe(1);
    emit({ type: "read", chat: to });
    await settle();
    expect((await conv(to))!.unreadCount).toBe(0);
  });

  it("abrir no LegalOS zera as não lidas e NÃO manda 'lida' ao contato pelo QR (reprovado pelo dono)", async () => {
    const to = chat();
    await live(msg("H1", to, "a", ago(3000)));
    await live(msg("H2", to, "b", ago(2000)));
    expect((await openConversation(A.ctx, (await conv(to))!.id)).conversation.unreadCount).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect((await conv(to))!.unreadCount).toBe(0);
    expect(liveSessions.get(accountId)!.session).not.toHaveProperty("markRead");
  });

  it("F-3: ficha (markRead: false) e perfil só leitura não zeram as não lidas", async () => {
    const to = chat();
    await live(msg("I1", to, "a", ago(3000)));
    const id = (await conv(to))!.id;
    expect((await openConversation(A.ctx, id, { markRead: false })).conversation.unreadCount).toBe(1);
    const viewer = await addMember(A.org.id, "VIEWER", "leitor").catch(() => null);
    const base = viewer?.ctx ?? A.ctx;
    const readOnly: TenantContext = { ...base, permissions: new Set([...base.permissions, "whatsapp:read" as const].filter((p) => p !== "whatsapp:write")) };
    expect((await openConversation(readOnly, id)).conversation.unreadCount).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect((await conv(to))!.unreadCount).toBe(1);
  });

  it("S-8: ligação não atendida reabre a conversa e soma uma não lida, uma única vez", async () => {
    const to = chat();
    await live(msg("J1", to, "a", ago(5 * HOUR)));
    await db.whatsappConversation.updateMany({ where: { accountId, waId: to }, data: { status: "CLOSED", serviceStatus: "CLOSED", closedAt: ago(4 * HOUR), unreadCount: 0, lastMessageAt: ago(4 * HOUR) } });
    for (const status of ["offer", "timeout", "timeout", "terminate"] as const) emit({ type: "call", call: { id: "CALL1", chat: to, status, video: false, at: new Date() } });
    await settle();
    expect(await conv(to)).toMatchObject({ status: "OPEN", unreadCount: 1 });
  });

  it("S-10: status que chega antes de a mensagem ser gravada não se perde", async () => {
    const to = chat();
    await live(msg("K1", to, "a", ago(3000)));
    emit({ type: "status", id: `FAKE${fakeQr.state.counter + 1}`, status: "delivered" });
    await settle();
    const r = await sendMessage(A.ctx, (await conv(to))!.id, "oi");
    expect((await db.whatsappMessage.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("DELIVERED");
  });

  it("S-13 e F-6: falha aparece como não enviada na lista e a checklist devolve FAILED", async () => {
    const to = chat();
    await live(msg("L1", to, "a", ago(3000)));
    const id = (await conv(to))!.id;
    const list = await saveChecklist(A.ctx, null, { title: "Documentos", items: ["RG"] });
    fakeQr.state.failSend = "fora do ar";
    const r = await sendChecklistAction(id, list.id);
    fakeQr.state.failSend = null;
    expect(r).toMatchObject({ ok: true, data: { status: "FAILED" } });
    expect((await conv(to))!.lastPreview).toMatch(/^Não enviada/);
  });

  it("S-1: resposta de publicação repetida pela sincronização não aprova um pedido criado depois", async () => {
    const phone = "5521988887777";
    await db.noticeWhatsappAsk.create({ data: { organizationId: A.org.id, noticeId: crypto.randomUUID(), userId: A.ctx.userId, waId: phone, code: "ABC", title: "t" } });
    expect(await handleNoticeReply(A.org.id, accountId, phone, "ok", new Date(), ago(2 * HOUR))).toBe(false);
  });

  it("S-7: mídia de número adicional é baixada com o token desse número", async () => {
    const M = await makeOrgWithOwner("meta2");
    orgs.push(M.org.id);
    const key = Buffer.alloc(32, 7);
    const account = (phoneNumberId: string, token: string, isPrimary: boolean) =>
      db.whatsappAccount.create({ data: { organizationId: M.org.id, label: phoneNumberId, phoneNumberId, isPrimary, tokenEnc: sealBytes(Buffer.from(token), key), createdById: M.ctx.userId } });
    await account("1000001", "token-errado-do-principal-000000", true);
    const second = await account("1000002", WA_TOKEN, false);
    fake.addMedia("m1", "audio/ogg", Buffer.from("OggS-teste"));
    const ev = inbound("1000002", { id: "wamid.AUD1", from: "5571988880000", media: { type: "audio", id: "m1", mime: "audio/ogg" } });
    await handleWebhook(ev.body, ev.signature);
    const m = await db.whatsappMessage.findFirstOrThrow({ where: { waMessageId: "wamid.AUD1" } });
    expect(m.error).toBeNull();
    expect(m.mediaKey).not.toBeNull();
    fake.requests.length = 0;
    const c = await db.whatsappConversation.findFirstOrThrow({ where: { accountId: second.id } });
    await openConversation(M.ctx, c.id);
    await vi.waitFor(() => expect(fake.requests.some((r) => r.body?.status === "read" && r.path.includes("1000002"))).toBe(true));
  });

  it("R-1: mensagem sem telefone (só o identificador do usuário) não é descartada", async () => {
    const M = await makeOrgWithOwner("bsuid");
    orgs.push(M.org.id);
    await db.whatsappAccount.create({ data: { organizationId: M.org.id, label: "n", phoneNumberId: "2000001", tokenEnc: sealBytes(Buffer.from(WA_TOKEN), Buffer.alloc(32, 7)), createdById: M.ctx.userId } });
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "2000001" }, contacts: [{ profile: { name: "Ana" }, user_id: "BR.1234567890" }], messages: [{ id: "wamid.BS1", from_user_id: "BR.1234567890", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "olá" } }] } }] }] });
    await handleWebhook(body, signBody(body, APP_SECRET));
    const c = await db.whatsappConversation.findFirstOrThrow({ where: { organizationId: M.org.id } });
    expect(c).toMatchObject({ waId: "bsuid:BR.1234567890", contactName: "Ana", unreadCount: 1 });
    fake.requests.length = 0;
    const r = await sendMessage(M.ctx, c.id, "oi");
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/telefone/);
    expect(fake.requests.filter((x) => x.path.endsWith("/messages"))).toHaveLength(0);
  });

  it("C-2: a aba do processo não zera as não lidas; responder por ela zera o contador", async () => {
    const to = chat();
    await live(msg("M1", to, "a", ago(3000)));
    const c = (await conv(to))!;
    const cs = await db.case.create({ data: { organizationId: A.org.id, title: "Processo", number: "0009999-11.2026.8.05.0001" } });
    await db.whatsappConversation.update({ where: { id: c.id }, data: { caseId: cs.id } });
    for (let i = 0; i < 2; i++) await CaseChatPanel({ ctx: A.ctx, caseId: cs.id, selectedConversationId: c.id });
    await new Promise((r) => setTimeout(r, 50));
    expect((await conv(to))!.unreadCount).toBe(1);
    fakeQr.state.failSend = "fora do ar";
    await sendMessage(A.ctx, c.id, "tentativa");
    fakeQr.state.failSend = null;
    expect((await conv(to))!.unreadCount).toBe(1);
    await sendMessage(A.ctx, c.id, "resposta");
    expect((await conv(to))!.unreadCount).toBe(0);
  });

  it("C-2: encaminhar uma mensagem para outra conversa não zera as não lidas de lá", async () => {
    const from = chat();
    const to = chat();
    await live(msg("N1", from, "documento", ago(3000)));
    await live(msg("N2", to, "pergunta", ago(2000)));
    const source = await db.whatsappMessage.findFirstOrThrow({ where: { conversationId: (await conv(from))!.id, direction: "IN" } });
    await forwardMessage(A.ctx, source.id, [(await conv(to))!.id]);
    expect((await conv(to))!.unreadCount).toBe(1);
  });

  it("C-3: PARAR recuperado após queda registra a saída sem responder nem anunciar a mensagem", async () => {
    const to = chat();
    await live(msg("O1", to, "oi", ago(72 * HOUR)));
    const c = (await conv(to))!;
    await db.whatsappMessage.updateMany({ where: { organizationId: A.org.id, createdAt: { gt: ago(72 * HOUR) } }, data: { createdAt: ago(73 * HOUR) } });
    const entry = await db.financeEntry.create({ data: { organizationId: A.org.id, kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100.00", issueDate: new Date(), dueDate: new Date() } });
    await db.whatsappBillingSend.create({ data: { organizationId: A.org.id, entryId: entry.id, conversationId: c.id, kind: "DUE", status: "SENT" } });
    await restart();
    fakeQr.state.sent.length = 0;
    vi.mocked(emitChatEvent).mockClear();
    emit({ type: "history", messages: [msg("O2", to, "PARAR", ago(30 * HOUR))] });
    await settle();
    expect(await db.whatsappBillingOptout.findFirst({ where: { organizationId: A.org.id, waId: to } })).not.toBeNull();
    expect(fakeQr.state.sent).toHaveLength(0);
    expect(vi.mocked(emitChatEvent).mock.calls.filter((x) => x[1] === "chat.message.received")).toHaveLength(0);
  });

  it("C-3: resposta de publicação e mensagem ao assistente, atrasadas, não geram envio", async () => {
    const phone = "5521977776666";
    const ask = await db.noticeWhatsappAsk.create({ data: { organizationId: A.org.id, noticeId: crypto.randomUUID(), userId: A.ctx.userId, waId: phone, code: "ACD", title: "t", createdAt: ago(48 * HOUR) } });
    const member = "5521966665555";
    await db.pushPreference.create({ data: { organizationId: A.org.id, userId: A.ctx.userId, whatsappPhone: member, whatsappAgent: true } });
    await db.ruteSettings.create({ data: { organizationId: A.org.id, whatsappAgentEnabled: true } });
    await restart();
    fakeQr.state.sent.length = 0;
    emit({ type: "message", msg: msg("P1", phone, "não ACD", ago(20 * HOUR)) });
    emit({ type: "message", msg: msg("P2", member, "quais prazos?", ago(20 * HOUR)) });
    await settle();
    await new Promise((r) => setTimeout(r, 100));
    expect((await db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: ask.id } })).status).toBe("REJECTED");
    expect((await db.whatsappAgentMessage.findFirstOrThrow({ where: { organizationId: A.org.id } })).status).toBe("SKIPPED");
    expect(fakeQr.state.sent).toHaveLength(0);
    expect(await conv(member)).toBeNull();
  });

  it("C-4: envio travado não segura o que chega, e o eco dele continua fora do Chat", async () => {
    const [other, stuck] = [chat(), chat()];
    await live(msg("Q0", other, "antes", ago(5000)));
    let release!: () => void;
    fakeQr.state.hang = new Promise<void>((r) => (release = r));
    fakeQr.state.echo = "message";
    process.env.WHATSAPP_QR_ECHO_WAIT_MS = "100";
    const sending = sendSignatureWhatsapp(A.org.id, stuck, "code", { code: "654321" }, "Seu código de assinatura é 654321");
    try {
      await vi.waitFor(() => expect(fakeQr.state.sent.some((s) => s.chat === stuck)).toBe(true));
      emit({ type: "message", msg: msg("Q1", other, "chegou durante o envio") });
      await vi.waitFor(async () => expect((await conv(other))!.unreadCount).toBe(2), { timeout: 3000 });
      expect(await conv(stuck)).toBeNull();
    } finally {
      release();
      fakeQr.state.hang = null;
      fakeQr.state.echo = null;
    }
    await sending;
    await new Promise((r) => setTimeout(r, 100));
    await settle();
    expect(await conv(stuck)).toBeNull();
  });

  const history = async (...m: QrInbound[]) => {
    emit({ type: "history", messages: m });
    await settle();
  };
  const closeAndAge = async (waId: string) => {
    await db.whatsappConversation.updateMany({ where: { accountId, waId }, data: { status: "CLOSED", serviceStatus: "CLOSED", closedAt: ago(71 * HOUR), unreadCount: 0, lastMessageAt: ago(73 * HOUR), lastInboundAt: ago(73 * HOUR) } });
    await db.whatsappMessage.updateMany({ where: { organizationId: A.org.id, createdAt: { gt: ago(72 * HOUR) } }, data: { createdAt: ago(73 * HOUR) } });
  };
  const warnings = (userId: string) => db.notification.findMany({ where: { userId, kind: { startsWith: "notice.whatsapp" } }, orderBy: { createdAt: "asc" } });
  const ask = (waId: string, code: string) => db.noticeWhatsappAsk.create({ data: { organizationId: A.org.id, noticeId: crypto.randomUUID(), userId: A.ctx.userId, waId, code, title: "t", createdAt: ago(48 * HOUR) } });

  it("J-1: resposta atrasada sem código, com dois pedidos, deixa aviso e não muda pedido", async () => {
    const phone = "5521955550001";
    const [a, b] = [await ask(phone, "AA1"), await ask(phone, "AA2")];
    await db.notification.deleteMany({ where: { userId: A.ctx.userId } });
    fakeQr.state.sent.length = 0;
    await live(msg("R1", phone, "ok", ago(20 * HOUR)));
    const w = await warnings(A.ctx.userId);
    expect(w).toHaveLength(1);
    expect(w[0]!.body).toMatch(/nenhum prazo/i);
    expect(fakeQr.state.sent).toHaveLength(0);
    expect(await db.noticeWhatsappAsk.count({ where: { id: { in: [a.id, b.id] }, status: "SENT" } })).toBe(2);
    // a mesma resposta, repetida pela sincronização depois que sobra um só pedido, não aprova o outro
    await db.noticeWhatsappAsk.update({ where: { id: a.id }, data: { status: "REJECTED" } });
    await history(msg("R1", phone, "ok", ago(20 * HOUR)));
    await live(msg("R1", phone, "ok", ago(20 * HOUR)));
    expect((await db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("SENT");
  });

  it("J-1: erro ao criar o prazo gera notificação interna, com ou sem atraso", async () => {
    for (const [phone, code, at, id] of [["5521955550002", "BB1", ago(20 * HOUR), "R2"], ["5521955550003", "BB2", ago(1000), "R3"]] as const) {
      const a = await ask(phone, code);
      await db.notification.deleteMany({ where: { userId: A.ctx.userId } });
      await live(msg(id, phone, `ok ${code}`, at));
      expect((await db.noticeWhatsappAsk.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("FAILED");
      const w = await warnings(A.ctx.userId);
      expect(w).toHaveLength(1);
      expect(w[0]!.body).toMatch(/Não consegui criar/);
    }
  });

  it("pergunta atrasada ao assistente deixa aviso para quem perguntou", async () => {
    await db.notification.deleteMany({ where: { userId: A.ctx.userId } });
    await live(msg("S1", "5521966665555", "quanto a Maria deve?", ago(20 * HOUR)));
    const w = await db.notification.findFirst({ where: { userId: A.ctx.userId, kind: "rute.whatsapp_late" } });
    expect(w?.body).toContain("quanto a Maria deve?");
  });

  it("J-2: envio do sistema antes da sincronização não esconde a mensagem perdida", async () => {
    const to = chat();
    await live(msg("T1", to, "oi", ago(72 * HOUR)));
    await closeAndAge(to);
    await restart();
    await systemSendText(A.org.id, (await conv(to))!.id, "lembrete automático");
    await history(msg("T2", to, "preciso de ajuda", ago(2 * HOUR)));
    const c = (await conv(to))!;
    expect(c).toMatchObject({ status: "OPEN", unreadCount: 1 });
    expect(c.lastPreview).toContain("lembrete automático");
  });

  it("J-2: segunda queda logo depois de outra mensagem não transforma a perdida em histórico", async () => {
    const [to, other] = [chat(), chat()];
    await live(msg("U1", to, "oi", ago(72 * HOUR)));
    await closeAndAge(to);
    await restart();
    await live(msg("U2", other, "outro cliente"));
    await reconnect();
    await history(msg("U3", to, "urgente", ago(26 * HOUR)));
    expect(await conv(to)).toMatchObject({ status: "OPEN", unreadCount: 1 });
  });

  it("J-2: a marca de sincronia só avança depois de um tempo conectado", async () => {
    process.env.WHATSAPP_QR_SYNC_SETTLE_MS = "150";
    try {
      await reconnect();
      const before = (await mark())!.updatedAt;
      emit({ type: "open", phone: "5571999990000" });
      await new Promise((r) => setTimeout(r, 50));
      expect((await mark())!.updatedAt).toEqual(before);
      await vi.waitFor(async () => expect((await mark())!.updatedAt.getTime()).toBeGreaterThan(before.getTime()), { timeout: 2000 });
    } finally {
      delete process.env.WHATSAPP_QR_SYNC_SETTLE_MS;
    }
  });

  it("J-6: mensagem nova processada antes das perdidas conta todas", async () => {
    const to = chat();
    await live(msg("V1", to, "oi", ago(72 * HOUR)));
    await closeAndAge(to);
    await restart();
    await live(msg("V3", to, "a mais nova"));
    await history(msg("V2", to, "a perdida", ago(2 * HOUR)));
    const c = (await conv(to))!;
    expect(c.unreadCount).toBe(2);
    expect(c.lastPreview).toBe("a mais nova");
    expect(c.lastInboundAt!.getTime()).toBeGreaterThan(ago(HOUR).getTime());
  });

  it("J-3: contato bloqueado que liga não reabre a conversa nem soma não lida", async () => {
    const to = chat();
    await live(msg("W1", to, "a", ago(5 * HOUR)));
    await db.whatsappConversation.updateMany({ where: { accountId, waId: to }, data: { status: "CLOSED", serviceStatus: "CLOSED", closedAt: ago(4 * HOUR), unreadCount: 0 } });
    await db.$executeRaw`INSERT INTO chat_contact_controls(organization_id,account_id,wa_id,blocked) VALUES(${A.org.id}::uuid,${accountId}::uuid,${to},true)`;
    emit({ type: "call", call: { id: "CALL2", chat: to, status: "timeout", video: false, at: new Date() } });
    await settle();
    expect(await conv(to)).toMatchObject({ status: "CLOSED", unreadCount: 0 });
  });

  it("J-4: contato sem telefone vira lead", async () => {
    const to = "bsuid:BR.999";
    await live(msg("X1", to, "quero uma consulta", ago(1000)));
    const r = await createLeadFromConversation(A.ctx, (await conv(to))!.id);
    expect((await db.lead.findUniqueOrThrow({ where: { id: r.id } })).phone ?? "").toBe("");
  });

  it("J-5: falha informada depois aparece na lista, sem mexer se já há mensagem mais nova", async () => {
    const to = chat();
    await live(msg("Y1", to, "a", ago(3000)));
    const id = (await conv(to))!.id;
    await sendMessage(A.ctx, id, "segue o boleto", { sign: false });
    emit({ type: "status", id: `FAKE${fakeQr.state.counter}`, status: "failed" });
    await vi.waitFor(async () => expect((await conv(to))!.lastPreview).toBe("Não enviada: segue o boleto"));
    await sendMessage(A.ctx, id, "primeira", { sign: false });
    const first = fakeQr.state.counter;
    await sendMessage(A.ctx, id, "segunda", { sign: false });
    emit({ type: "status", id: `FAKE${first}`, status: "failed" });
    await new Promise((r) => setTimeout(r, 100));
    expect((await conv(to))!.lastPreview).toBe("segunda");
  });
});
