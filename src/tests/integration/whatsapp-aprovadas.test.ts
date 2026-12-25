/** Itens aprovados em 24/12/2026 (docs/whatsapp-revisao/07-veredito.md): 6, 7, 8, 9 e 10. O item 1 está em whatsapp-sync.test.ts. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { sealBytes } from "@/lib/security/pfx";
import { totpCode, totpStep } from "@/lib/security/totp";
import { signBody } from "@/lib/whatsapp/signature";
import { setQrDriver } from "@/lib/whatsapp/qr";
import { fakeDriver, fakeQr } from "@/lib/whatsapp/qr/fake-driver";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { QrInbound } from "@/lib/whatsapp/qr/types";
import { blockedAction } from "@/modules/whatsapp/workbench-actions";
import { connectionStatusAction, resendMessageAction, searchMessagesAction } from "@/modules/whatsapp/actions";
import { confirmEnrollment, startEnrollment } from "@/server/services/mfa.service";
import { connectQr, disconnectQr, stopQrSession } from "@/server/services/whatsapp-qr.service";
import { handleWebhook } from "@/server/services/whatsapp-webhook.service";
import { setServiceStatus } from "@/server/services/chat-lifecycle.service";
import { listAutomationRuns, saveAutomation } from "@/server/services/chat-automation.service";
import { delegateToResponsible } from "@/server/services/chat-dialogs.service";
import { runSlaCheck } from "@/server/services/chat-sla.service";
import { getTask } from "@/server/services/task.service";
import { conversationPanel } from "@/server/services/chat-panel.service";
import { exportAllCsv, exportConversationCsv } from "@/server/services/chat-report.service";
import { forwardMessage, notifyMentions } from "@/server/services/chat-tools.service";
import { cancelScheduled, listScheduled, scheduleMessage, setExtrasSettings } from "@/server/services/chat-extras.service";
import { searchMessages } from "@/server/services/chat-search.service";
import { connectionOverview } from "@/server/services/whatsapp-connection.service";
import { assignConversation, findContactWhatsapp, getMessageMedia, listConversations, listConversationsAwaitingReply, openConversation, resendMessage, sendFile, sendMessage, unreadTotal } from "@/server/services/whatsapp.service";
import { APP_SECRET, startFakeWhatsapp, WA_TOKEN } from "./fake-whatsapp";
import { addMember, META, makeOrgWithOwner } from "./helpers";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/session", () => ({ requireTenant: async () => ({ ctx: session.ctx }), getRequestMeta: async () => ({ ip: null, userAgent: null, correlationId: null }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

const fake = startFakeWhatsapp();
const saved = { ...process.env };
const realFetch = globalThis.fetch;
const external: string[] = [];
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Math.floor((Date.now() - ms) / 1000) * 1000);
const msg = (id: string, chat: string, text: string | null, at = new Date(), fromMe = false, extra: Partial<QrInbound> = {}): QrInbound => ({ id, chat, fromMe, name: fromMe ? null : "Contato", text, timestamp: at, media: null, ...extra });
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

describe("WhatsApp: itens aprovados", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let M: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let accountId: string;
  let n = 0;
  const chat = () => `55718${String(90000000 + ++n)}`;
  const emit = (e: Parameters<typeof fakeQr.emit>[1]) => fakeQr.emit(accountId, e);
  const settle = async () => {
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 3; i++) await Promise.all([liveSessions.get(accountId)?.events, liveSessions.get(accountId)?.history]);
  };
  const conv = (waId: string) => db.whatsappConversation.findFirstOrThrow({ where: { organizationId: A.org.id, waId } });
  const live = async (m: QrInbound) => {
    emit({ type: "message", msg: m });
    await settle();
  };
  const messages = async (ctx: typeof A.ctx, id: string) => (await openConversation(ctx, id, { markRead: false })).messages;
  const metaPost = async (items: unknown[]) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "3000001" }, contacts: [{ profile: { name: "Bia" } }], messages: items } }] }] });
    await handleWebhook(body, signBody(body, APP_SECRET));
  };

  beforeAll(async () => {
    // Nenhum teste daqui pode sair da máquina.
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) {
        external.push(url.host);
        throw new Error("chamada externa bloqueada no teste");
      }
      return realFetch(input, init);
    }) as typeof fetch;
    process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.WHATSAPP_QR_MIN_GAP_MS = "0";
    const url = await fake.start();
    Object.assign(process.env, { WHATSAPP_API_URL: url, WHATSAPP_APP_SECRET: APP_SECRET });
    setQrDriver(fakeDriver);
    fakeQr.reset();
    A = await makeOrgWithOwner("aprov");
    M = await makeOrgWithOwner("aprov-meta");
    session.ctx = A.ctx;
    const s = await startEnrollment(A.owner.id, A.owner.email);
    await confirmEnrollment(A.owner.id, totpCode(s.secret, totpStep()), META);
    accountId = (await connectQr(A.ctx, { label: "Atendimento", riskAck: true })).id;
    emit({ type: "open", phone: "5571999990000" });
    await settle();
    await db.whatsappAccount.create({ data: { organizationId: M.org.id, label: "Oficial", phoneNumberId: "3000001", tokenEnc: sealBytes(Buffer.from(WA_TOKEN), Buffer.alloc(32, 7)), createdById: M.ctx.userId } });
  });
  afterAll(async () => {
    await db.whatsappAccount.deleteMany({ where: { organizationId: { in: [A.org.id, M.org.id] } } });
    await stopQrSession(accountId, { logout: false });
    setQrDriver(null);
    await fake.stop();
    globalThis.fetch = realFetch;
    process.env = { ...saved };
  });

  it("item 6: bloquear impede envio e não conta, reabre nem distribui o que chega; desbloquear volta ao normal", async () => {
    const to = chat();
    await live(msg("K1", to, "oi", ago(3000)));
    const c = await conv(to);
    await db.whatsappConversation.update({ where: { id: c.id }, data: { status: "CLOSED", serviceStatus: "CLOSED", closedAt: ago(2000), unreadCount: 0 } });
    expect((await blockedAction(c.id, true, "Contato abusivo")).ok).toBe(true);
    await live(msg("K2", to, "insistindo", new Date()));
    expect(await conv(to)).toMatchObject({ status: "CLOSED", unreadCount: 0, assignedToId: null, lastPreview: "insistindo" });
    expect(await db.whatsappMessage.count({ where: { conversationId: c.id, body: "insistindo" } })).toBe(1);
    expect((await openConversation(A.ctx, c.id)).conversation.blocked).toBe(true);
    const sent = fakeQr.state.sent.length;
    await expect(sendMessage(A.ctx, c.id, "resposta")).rejects.toThrow(/bloquead/i);
    expect(fakeQr.state.sent).toHaveLength(sent);
    const readOnly = { ...A.ctx, permissions: new Set(["whatsapp:read" as const]) };
    session.ctx = readOnly;
    expect((await blockedAction(c.id, false, "tentativa")).ok).toBe(false);
    session.ctx = A.ctx;
    expect((await blockedAction(c.id, false, "Resolvido")).ok).toBe(true);
    await live(msg("K3", to, "voltei", new Date()));
    expect(await conv(to)).toMatchObject({ status: "OPEN", unreadCount: 1 });
  });

  it("item 7: queda curta não avisa; queda longa avisa uma vez; saída do aparelho avisa na hora", async () => {
    const alerts = () => db.notification.findMany({ where: { organizationId: A.org.id, kind: "whatsapp.disconnected" } });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const overview = async () => (await connectionOverview(A.ctx))[0]!;
    const open = async () => {
      await vi.waitFor(async () => expect((await overview()).state).toBe("QR")); // o socket novo já pediu o QR
      emit({ type: "open", phone: "5571999990000" });
      await vi.waitFor(async () => expect(await overview()).toMatchObject({ connected: true, downSince: null }));
    };
    /** Cai, espera o serviço criar a sessão nova (o socket antigo não fala mais) e devolve. */
    const drop = async () => {
      const before = fakeQr.state.sessions;
      emit({ type: "close", loggedOut: false, reason: "rede" });
      await vi.waitFor(() => expect(fakeQr.state.sessions).toBe(before + 1), { timeout: 5000 });
      await wait(30);
    };
    await live(msg("L1", chat(), "oi"));
    expect((await overview()).lastReceivedAt).not.toBeNull();

    process.env.WHATSAPP_DOWN_ALERT_MS = "4000";
    await drop();
    expect(await overview()).toMatchObject({ connected: false, state: expect.stringMatching(/CONNECTING|QR/) });
    await open();
    await wait(2500); // passa do prazo da primeira queda
    expect(await alerts()).toHaveLength(0);

    process.env.WHATSAPP_DOWN_ALERT_MS = "200";
    await drop();
    await vi.waitFor(async () => expect(await alerts()).toHaveLength(1), { timeout: 3000 });
    expect((await alerts())[0]).toMatchObject({ userId: A.ctx.userId, link: "/atendimento/configuracoes" });
    // Volta e cai de novo dentro do intervalo mínimo entre avisos: não repete.
    await open();
    await drop();
    await wait(400);
    expect(await alerts()).toHaveLength(1);

    // Sessão removida no aparelho: avisa sem esperar.
    await open();
    process.env.WHATSAPP_DOWN_ALERT_MS = "60000";
    emit({ type: "close", loggedOut: true, reason: "logout" });
    await vi.waitFor(async () => expect(await alerts()).toHaveLength(2));

    // Desconexão pedida pela equipe não é queda.
    await connectQr(A.ctx, { label: "Atendimento", riskAck: true });
    await open();
    await disconnectQr(A.ctx);
    await wait(100);
    expect(await alerts()).toHaveLength(2);
    expect(await overview()).toMatchObject({ connected: false, downSince: null });
    expect((await connectionStatusAction()).ok).toBe(true);
    await connectQr(A.ctx, { label: "Atendimento", riskAck: true });
    await open();
  }, 40_000);

  it("item 8 (QR): citação, reação, edição e exclusão são guardadas; o original é preservado e nada é enviado", async () => {
    const to = chat();
    await live(msg("R1", to, "valor é 100", ago(5000)));
    await live(msg("R2", to, "isso", ago(4000), false, { quotedId: "R1" }));
    const c = await conv(to);
    const sent = fakeQr.state.sent.length;
    const at = (id: string, action: NonNullable<QrInbound["action"]>, ageMs: number, fromMe = false) => live(msg(id, to, null, ago(ageMs), fromMe, { action }));

    await at("A1", { kind: "reaction", target: "R1", value: "👍" }, 3000);
    await at("A2", { kind: "reaction", target: "R1", value: "❤️" }, 2000, true);
    await at("A3", { kind: "edit", target: "R2", value: "isso mesmo" }, 2000);
    await at("A4", { kind: "edit", target: "R1", value: "não é minha" }, 1000, true); // lado errado
    let [first, second] = await messages(A.ctx, c.id);
    expect(first).toMatchObject({ body: "valor é 100", editedBody: null, reactions: { contact: "👍", team: "❤️" } });
    expect(second).toMatchObject({ body: "isso", editedBody: "isso mesmo", replyTo: { id: first!.id, direction: "IN", text: "valor é 100", deleted: false } });
    expect(second!.editedAt).not.toBeNull();
    expect(await conv(to)).toMatchObject({ unreadCount: 2, lastPreview: "isso mesmo" });

    await at("A5", { kind: "reaction", target: "R1", value: null }, 1000);
    await at("A6", { kind: "delete", target: "R2", value: null }, 500);
    [first, second] = await messages(A.ctx, c.id);
    expect(first!.reactions).toEqual({ contact: null, team: "❤️" });
    expect(second).toMatchObject({ body: "isso", editedBody: "isso mesmo" });
    expect(second!.deletedAt).not.toBeNull();
    expect(await conv(to)).toMatchObject({ lastPreview: "Mensagem apagada", unreadCount: 2 });
    await expect(forwardMessage(A.ctx, second!.id, [c.id])).rejects.toThrow(/apagada/);
    expect(fakeQr.state.sent).toHaveLength(sent);

    // Outro contato não altera esta conversa.
    await live(msg("X1", chat(), null, new Date(), false, { action: { kind: "delete", target: "R1", value: null } }));
    expect((await messages(A.ctx, c.id))[0]!.deletedAt).toBeNull();

    // O aviso chegou antes da mensagem: é aplicado quando ela é gravada.
    await at("A7", { kind: "edit", target: "R9", value: "corrigida" }, 100);
    await live(msg("R9", to, "errada", ago(200)));
    expect((await messages(A.ctx, c.id)).at(-1)).toMatchObject({ body: "errada", editedBody: "corrigida" });
  });

  it("item 8 (Meta): resposta, reação, edição e exclusão pelo webhook", async () => {
    const from = "5571977776666";
    const base = { from, timestamp: String(Math.floor(Date.now() / 1000) - 10) };
    await metaPost([{ ...base, id: "wamid.T1", type: "text", text: { body: "primeira" } }]);
    await metaPost([{ ...base, id: "wamid.T2", timestamp: String(Number(base.timestamp) + 2), type: "text", text: { body: "segunda" }, context: { from: "55", id: "wamid.T1" } }]);
    const before = fake.requests.length;
    const items = [
      { ...base, id: "wamid.r", type: "reaction", reaction: { message_id: "wamid.T1", emoji: "🙏" } },
      { ...base, id: "wamid.e", type: "edit", edit: { original_message_id: "wamid.T2", message: { type: "text", text: { body: "segunda corrigida" } } } },
      { ...base, id: "wamid.d", type: "revoke", revoke: { original_message_id: "wamid.T1" } },
      { ...base, id: "wamid.n", type: "reaction", reaction: { message_id: "wamid.NAO-EXISTE", emoji: "x" } },
    ];
    await metaPost(items);
    await metaPost(items); // a Meta reentrega
    const c = await db.whatsappConversation.findFirstOrThrow({ where: { organizationId: M.org.id } });
    const [a, b] = await messages(M.ctx, c.id);
    expect(a).toMatchObject({ body: "primeira", reactions: { contact: "🙏", team: null } });
    expect(a!.deletedAt).not.toBeNull();
    expect(b).toMatchObject({ body: "segunda", editedBody: "segunda corrigida", replyTo: { id: a!.id, text: "primeira", deleted: true } });
    expect(c.unreadCount).toBe(2);
    expect(await db.whatsappMessage.count({ where: { conversationId: c.id } })).toBe(2);
    expect(fake.requests.length).toBe(before);
  });

  it("item 9: reenvio manual usa a mesma mensagem e clique duplo envia uma vez só", async () => {
    const to = chat();
    await live(msg("S1", to, "oi"));
    const c = await conv(to);
    fakeQr.state.failSend = "fora do ar";
    const text = await sendMessage(A.ctx, c.id, "segue o horário");
    const file = await sendFile(A.ctx, c.id, { buffer: PNG, name: "foto.png" }, "comprovante");
    expect([text.status, file.status]).toEqual(["FAILED", "FAILED"]);
    fakeQr.state.failSend = null;
    const body = (await db.whatsappMessage.findUniqueOrThrow({ where: { id: text.id } })).body;
    const sent = fakeQr.state.sent.length;
    const [x, y] = await Promise.allSettled([resendMessage(A.ctx, text.id), resendMessage(A.ctx, text.id)]);
    expect([x.status, y.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(fakeQr.state.sent).toHaveLength(sent + 1);
    expect(fakeQr.state.sent.at(-1)!.body).toBe(body);
    expect(await db.whatsappMessage.findUniqueOrThrow({ where: { id: text.id } })).toMatchObject({ status: "SENT", error: null });
    expect((await resendMessageAction(text.id)).ok).toBe(false); // já enviada

    expect(await resendMessageAction(file.id)).toMatchObject({ ok: true, data: { status: "SENT" } });
    expect(fakeQr.state.sent.at(-1)).toMatchObject({ kind: "media", filename: "foto.png", body: "comprovante" });
    expect(await db.whatsappMessage.count({ where: { conversationId: c.id, direction: "OUT" } })).toBe(2);

    fakeQr.state.failSend = "de novo";
    const again = await sendMessage(A.ctx, c.id, "terceira");
    expect(await resendMessage(A.ctx, again.id)).toMatchObject({ status: "FAILED" });
    fakeQr.state.failSend = null;
    await db.whatsappMessage.update({ where: { id: again.id }, data: { automatic: true } });
    await expect(resendMessage(A.ctx, again.id)).rejects.toThrow(/não pode ser reenviado/);
    await db.whatsappMessage.update({ where: { id: again.id }, data: { automatic: false } });
    await blockedAction(c.id, true, "bloqueio de teste");
    await expect(resendMessage(A.ctx, again.id)).rejects.toThrow(/bloquead/i);
    expect((await db.whatsappMessage.findUniqueOrThrow({ where: { id: again.id } })).status).toBe("FAILED");
  });

  it("item 10: conversa de processo sigiloso (principal ou adicional) não vaza para quem não é da equipe", async () => {
    const outsider = (await addMember(A.org.id, "LAWYER", "fora")).ctx;
    const insider = (await addMember(A.org.id, "LAWYER", "equipe")).ctx;
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true } });
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId: secret.id, userId: insider.userId } });
    const open = await db.case.create({ data: { organizationId: A.org.id, title: "Aberto" } });
    const client = await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Reservado", type: "PERSON", createdById: A.ctx.userId } });
    const [p, s, free] = [chat(), chat(), chat()];
    await live(msg("P1", p, "palavrachave principal", ago(3000)));
    await live(msg("P2", s, "palavrachave adicional", ago(2000), false, { media: { kind: "image", mime: "image/png", filename: "a.png", download: async () => PNG } }));
    await live(msg("P3", free, "palavrachave livre", ago(1000)));
    const [primary, linked, visible] = [await conv(p), await conv(s), await conv(free)];
    await db.whatsappConversation.update({ where: { id: primary.id }, data: { caseId: secret.id, clientId: client.id } });
    await db.whatsappConversation.update({ where: { id: linked.id }, data: { caseId: open.id } });
    await db.whatsappConversationCase.create({ data: { organizationId: A.org.id, conversationId: linked.id, caseId: secret.id } });
    const hidden = [primary.id, linked.id];
    const media = await db.whatsappMessage.findFirstOrThrow({ where: { conversationId: linked.id } });
    await setExtrasSettings(A.ctx, { scheduledEnabled: true });
    await scheduleMessage(insider, primary.id, { text: "agendada secreta", sendAt: new Date(Date.now() + HOUR) });
    const found = async (ctx: typeof A.ctx) => (await searchMessages(ctx, { q: "palavrachave" })).items.map((i) => i.conversationId).sort();

    for (const ctx of [A.ctx, insider]) expect(await found(ctx)).toEqual([...hidden, visible.id].sort());
    expect(await found(outsider)).toEqual([visible.id]);
    expect(await found(M.ctx)).toEqual([]); // outro escritório

    const listed = async (ctx: typeof A.ctx) => (await listConversations(ctx, "all", undefined, undefined, undefined, undefined, undefined, undefined, 200)).map((x) => x.id);
    expect(await listed(insider)).toEqual(expect.arrayContaining(hidden));
    const mine = await listed(outsider);
    for (const id of hidden) {
      expect(mine).not.toContain(id);
      expect((await listConversationsAwaitingReply(outsider, { limit: 200 })).map((x) => x.id)).not.toContain(id);
      await expect(openConversation(outsider, id)).rejects.toThrow(/não encontrada/);
      await expect(sendMessage(outsider, id, "oi")).rejects.toThrow(/não encontrada/);
      await expect(exportConversationCsv(outsider, id)).rejects.toThrow(/não encontrada/);
      await expect(conversationPanel(outsider, id)).rejects.toThrow(/não encontrada/);
      await expect(setServiceStatus(outsider, id, "RESOLVED")).rejects.toThrow(/não encontrada/);
    }
    await expect(getMessageMedia(outsider, media.id)).rejects.toThrow();
    await expect(forwardMessage(outsider, media.id, [visible.id])).rejects.toThrow();
    expect(await listScheduled(outsider)).toHaveLength(0);
    expect(await listScheduled(insider)).toHaveLength(1);
    expect(await unreadTotal(outsider)).toBeLessThan(await unreadTotal(insider));
    const manager = { ...outsider, permissions: new Set([...outsider.permissions, "whatsapp:manage" as const]) };
    const range = { from: ago(24 * HOUR), to: new Date(Date.now() + HOUR) };
    const csv = (await exportAllCsv(manager, range)).csv;
    expect(csv).toContain("palavrachave livre");
    expect(csv).not.toContain("palavrachave principal");
    expect(csv).not.toContain("palavrachave adicional");
    expect(await findContactWhatsapp(outsider, { clientId: client.id, leadId: null }, p)).toMatchObject({ conversation: null, blocked: true, restricted: true });

    await notifyMentions(A.ctx, primary.id, `@${(await db.user.findUniqueOrThrow({ where: { id: outsider.userId } })).name} veja o segredo`);
    expect(await db.notification.count({ where: { userId: outsider.userId } })).toBe(0);
    await expect(assignConversation(A.ctx, primary.id, outsider.userId)).rejects.toThrow(/sigiloso/);

    session.ctx = outsider;
    const viaAction = await searchMessagesAction("palavrachave");
    expect(viaAction.ok && viaAction.data!.items.map((i) => i.conversationId)).toEqual([visible.id]);
    // Cursor de uma conversa escondida não serve para paginar.
    expect((await searchMessages(outsider, { q: "palavrachave", before: media.id })).items).toEqual([]);
    session.ctx = A.ctx;
    await expect(searchMessages(A.ctx, { q: "ab" })).rejects.toThrow(/3 a 80/);
  });

  /** Conversa com nome e mensagem reconhecíveis, ligada a um processo sigiloso do qual `outsider` não participa. */
  const secretSetup = async (where: "linked" | "primary") => {
    const outsider = (await addMember(A.org.id, "LAWYER", `fora-${where}`)).ctx;
    const insider = (await addMember(A.org.id, "LAWYER", `equipe-${where}`)).ctx;
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true } });
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId: secret.id, userId: insider.userId } });
    const to = chat();
    await live(msg(`Q${to}`, to, "oi", ago(3000)));
    const c = await conv(to);
    await db.whatsappConversation.update({ where: { id: c.id }, data: { contactName: "Fulano Reservado" } });
    if (where === "primary") await db.whatsappConversation.update({ where: { id: c.id }, data: { caseId: secret.id } });
    else await db.whatsappConversationCase.create({ data: { organizationId: A.org.id, conversationId: c.id, caseId: secret.id } });
    return { outsider, insider, secret, to, c };
  };

  it.each(["linked", "primary"] as const)("V-1: automação não leva texto nem nome de conversa sigilosa (%s) para fora do processo", async (where) => {
    const { outsider, insider, secret, to, c } = await secretSetup(where);
    const word = `acordo-${where}`;
    const manager = { ...outsider, permissions: new Set([...outsider.permissions, "whatsapp:manage" as const]) };
    await saveAutomation(A.ctx, null, { name: `Fora ${where}`, trigger: "KEYWORD", triggerValue: word, oncePerConversation: false, active: true, actions: [
      { type: "CREATE_TASK", title: "Retornar {{contato}}: {{mensagem}}", assigneeId: outsider.userId, dueDays: 1 },
      { type: "NOTIFY", userId: outsider.userId },
      { type: "ASSIGN", userId: outsider.userId },
    ] });
    await saveAutomation(A.ctx, null, { name: `Dentro ${where}`, trigger: "KEYWORD", triggerValue: word, oncePerConversation: false, active: true, actions: [
      { type: "CREATE_TASK", title: "Ver {{contato}}", assigneeId: insider.userId, dueDays: 1 },
    ] });
    await live(msg(`Q2${to}`, to, `o valor do ${word} é 90 mil`, new Date()));

    const tasks = await db.task.findMany({ where: { organizationId: A.org.id, description: { contains: c.id } } });
    expect(tasks).toHaveLength(2);
    for (const t of tasks) {
      expect(`${t.title} ${t.description}`).not.toMatch(/90 mil|Fulano Reservado/);
      expect(t.caseId).toBe(secret.id);
      await expect(getTask(outsider, t.id)).rejects.toThrow();
    }
    expect(tasks.map((t) => t.assigneeId).sort()).toEqual([insider.userId, null].sort());
    expect(await db.notification.count({ where: { userId: outsider.userId } })).toBe(0);
    expect((await conv(to)).assignedToId).not.toBe(outsider.userId);
    expect((await listAutomationRuns(manager, 100)).map((r) => r.conversationId)).not.toContain(c.id);
    await db.whatsappAutomation.updateMany({ where: { organizationId: A.org.id }, data: { active: false } });
  });

  it("V-2: contato bloqueado não volta para 'Sem resposta' nem gera alerta de SLA", async () => {
    const to = chat();
    await live(msg("V2a", to, "pergunta", ago(3 * HOUR)));
    const c = await conv(to);
    const waiting = async () => [
      (await listConversationsAwaitingReply(A.ctx, { limit: 200 })).some((x) => x.id === c.id),
      (await listConversations(A.ctx, "waiting")).some((x) => x.id === c.id),
    ];
    expect(await waiting()).toEqual([true, true]);
    await blockedAction(c.id, true, "teste de bloqueio");
    expect(await waiting()).toEqual([false, false]);
    await live(msg("V2b", to, "insistindo", new Date()));
    expect(await waiting()).toEqual([false, false]);
    await db.whatsappSlaSettings.create({ data: { organizationId: A.org.id, enabled: true, minutes: 5, escalateUserId: A.ctx.userId } });
    await runSlaCheck(new Date());
    expect(await db.whatsappSlaAlert.count({ where: { conversationId: c.id } })).toBe(0);
    await db.whatsappSlaSettings.delete({ where: { organizationId: A.org.id } });
  });

  it("V-3: quem está fora do processo não cancela mensagem agendada", async () => {
    const { outsider, insider, c } = await secretSetup("linked");
    await setExtrasSettings(A.ctx, { scheduledEnabled: true });
    const { id } = await scheduleMessage(insider, c.id, { text: "agendada", sendAt: new Date(Date.now() + HOUR) });
    await expect(cancelScheduled(outsider, id)).rejects.toThrow(/não encontrada/);
    expect((await db.whatsappScheduledMessage.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
    await cancelScheduled(insider, id);
  });

  it("V-4: delegação não entrega conversa sigilosa a quem não a enxerga", async () => {
    const { outsider, c } = await secretSetup("linked");
    const client = await db.client.create({ data: { organizationId: A.org.id, name: "Cliente V4", type: "PERSON", createdById: A.ctx.userId } });
    const other = await db.case.create({ data: { organizationId: A.org.id, title: "Outro" } });
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId: other.id, clientId: client.id, name: "Cliente V4", role: "PLAINTIFF", isOurClient: true } });
    await db.caseMember.create({ data: { organizationId: A.org.id, caseId: other.id, userId: outsider.userId, role: "RESPONSIBLE" } });
    await db.whatsappConversation.update({ where: { id: c.id }, data: { clientId: client.id, assignedToId: null } });
    expect(await delegateToResponsible(A.org.id, c.id)).toBeNull();
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: c.id } })).assignedToId).toBeNull();
    expect(await db.notification.count({ where: { userId: outsider.userId } })).toBe(0);
  });

  it("V-5: dá para bloquear conversa cujo processo principal foi excluído", async () => {
    const to = chat();
    await live(msg("V5", to, "oi"));
    const c = await conv(to);
    const gone = await db.case.create({ data: { organizationId: A.org.id, title: "Excluído", deletedAt: new Date() } });
    await db.whatsappConversation.update({ where: { id: c.id }, data: { caseId: gone.id } });
    expect(await blockedAction(c.id, true, "contato abusivo")).toMatchObject({ ok: true });
  });

  it("nenhuma chamada externa foi feita", () => {
    expect(external).toEqual([]);
  });
});
