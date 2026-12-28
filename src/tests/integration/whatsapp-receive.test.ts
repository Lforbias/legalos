import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ingestHistoricalMessage, ingestMessage, resumePendingIngests, type IngestAccount, type IngestMessage } from "@/server/services/whatsapp-ingest.service";
import { startConversation } from "@/server/services/whatsapp.service";
import { markQrSessionsOffline } from "@/server/services/whatsapp-qr.service";
import { handleWebhook } from "@/server/services/whatsapp-webhook.service";
import { makeOrgWithOwner } from "./helpers";

const SECRET = "segredo-do-app-de-teste";
const signBody = (body: string) => `sha256=${createHmac("sha256", SECRET).update(body, "utf8").digest("hex")}`;

describe("recebimento do WhatsApp", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let account: IngestAccount;
  const msg = (id: string, waId: string, extra: Partial<IngestMessage> = {}): IngestMessage => ({ waMessageId: id, waId, contactName: "Ana", type: "text", text: "oi", timestamp: new Date(), fromMe: false, media: null, ...extra });
  const convs = (waIds: string[]) => db.whatsappConversation.findMany({ where: { accountId: account.id, waId: { in: waIds } } });

  beforeAll(async () => {
    process.env.WHATSAPP_APP_SECRET = SECRET;
    A = await makeOrgWithOwner("wa-rx");
    const a = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "Rx", provider: "META", phoneNumberId: "555000111", tokenEnc: "x", enabled: true, createdById: A.owner.id, awayEnabled: false } });
    account = { id: a.id, organizationId: A.org.id, awayEnabled: false, awayMessage: null, openFrom: a.openFrom, openUntil: a.openUntil, openDays: a.openDays };
  });
  afterAll(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    // O token falso não pode sobrar no banco compartilhado (a rotação de chaves tenta decifrar todos).
    await db.whatsappAccount.deleteMany({ where: { organizationId: A.org.id } });
  });

  it("casa a conversa com e sem o nono dígito (normal, histórica e ao iniciar)", async () => {
    const started = await startConversation(A.ctx, { phone: "(71) 98888-7777" });
    await ingestMessage(account, msg("n1", "557188887777"));
    await ingestHistoricalMessage(account, msg("h1", "557188887777", { timestamp: new Date(Date.now() - 86_400_000) }));
    const again = await startConversation(A.ctx, { phone: "71 8888-7777" });
    const all = await convs(["5571988887777", "557188887777"]);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: started.id, unreadCount: 1 });
    expect(again.id).toBe(started.id);
    expect(await db.whatsappMessage.count({ where: { conversationId: started.id, direction: "IN" } })).toBe(2);
  });

  it("mensagem atrasada conta como não lida; tipo não suportado vira marcador", async () => {
    await ingestMessage(account, msg("l1", "5571977776666", { noAutoReply: true, type: "unsupported", text: null }));
    const [c] = await convs(["5571977776666"]);
    expect(c).toMatchObject({ unreadCount: 1, status: "OPEN", lastPreview: "[tipo não suportado]" });
  });

  it("webhook não acrescenta 55 a número estrangeiro", async () => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "555000111" }, messages: [{ id: "wamid.US", from: "14155550123", type: "text", text: { body: "hi" }, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
    await handleWebhook(body, signBody(body));
    expect(await convs(["14155550123"])).toHaveLength(1);
  });

  it("mensagem que ficou pela metade é retomada uma vez pela rotina, sem reenvio", async () => {
    await ingestMessage(account, msg("p1", "5571966665555", { noAutoReply: true }));
    const saved = await db.whatsappMessage.findFirstOrThrow({ where: { waMessageId: "p1" } });
    await db.whatsappConversation.update({ where: { id: saved.conversationId }, data: { unreadCount: 0 } });
    const pend = (claimed: Date | null) => db.whatsappMessage.update({ where: { id: saved.id }, data: { ingestPending: { created: true, reopened: false }, ingestClaimedAt: claimed } });
    await pend(new Date()); // outro processo ainda trabalhando
    expect(await resumePendingIngests(new Date(), A.org.id)).toEqual({ resumed: 0, failed: 0 });
    await pend(null);
    expect(await resumePendingIngests(new Date(), A.org.id)).toEqual({ resumed: 1, failed: 0 });
    expect(await resumePendingIngests(new Date(), A.org.id)).toEqual({ resumed: 0, failed: 0 });
    expect((await db.whatsappConversation.findUniqueOrThrow({ where: { id: saved.conversationId } })).unreadCount).toBe(1);
  });

  it("QR desligado no servidor tira o 'Conectado'", async () => {
    const q = await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "QR", provider: "QR", isPrimary: false, enabled: true, qrState: "CONNECTED", riskAckAt: new Date(), createdById: A.owner.id } });
    await markQrSessionsOffline();
    expect((await db.whatsappAccount.findUniqueOrThrow({ where: { id: q.id } })).qrState).toBe("DISCONNECTED");
  });
});
