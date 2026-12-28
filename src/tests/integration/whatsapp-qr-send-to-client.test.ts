import { beforeAll, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { accountId: string; waId: string; body: string }[]);
vi.mock("@/lib/whatsapp/qr/live", async (orig) => {
  const real = await orig<typeof import("@/lib/whatsapp/qr/live")>();
  return {
    ...real,
    enqueueSend: async (accountId: string, fn: (s: unknown) => Promise<unknown>) =>
      fn({ sendText: async (waId: string, body: string) => (sent.push({ accountId, waId, body }), "msg-1"), sendMedia: async () => "m" }),
  };
});

import { db } from "@/lib/db/client";
import { sendToClient } from "@/server/services/chat-send.service";
import { startConversation } from "@/server/services/whatsapp.service";
import { makeOrgWithOwner } from "./helpers";

describe("Falar com o cliente pelo WhatsApp conectado por QR-Code", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clientId = "";
  let accountId = "";

  beforeAll(async () => {
    A = await makeOrgWithOwner("qr-send");
    accountId = (await db.whatsappAccount.create({ data: { organizationId: A.org.id, label: "QR", provider: "QR", riskAckAt: new Date(), isPrimary: true, enabled: true } })).id;
    clientId = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Luciano Teste", phone: "+55 11 95555-0002" } })).id;
  });

  it("abre a conversa e envia sem exigir a API oficial (sem janela de 24 h)", async () => {
    const conv = await startConversation(A.ctx, { phone: "+55 11 95555-0002", clientId });
    expect(conv.id).toBeTruthy();
    const r = await sendToClient(A.ctx, { clientId, text: "Olá, Luciano! Novidade no seu processo." }, "client");
    expect(r.error).toBeNull();
    expect(sent).toEqual([{ accountId, waId: "5511955550002", body: expect.stringMatching(/^\*.+\*\nOlá, Luciano! Novidade no seu processo\.$/) }]);
    expect(r.conversationId).toBe(conv.id);
  });

  it("número desligado continua bloqueando", async () => {
    await db.whatsappAccount.update({ where: { id: accountId }, data: { enabled: false } });
    await expect(startConversation(A.ctx, { phone: "+55 11 95555-0002", clientId })).rejects.toThrow(/desligado/);
    await db.whatsappAccount.update({ where: { id: accountId }, data: { enabled: true } });
  });
});
