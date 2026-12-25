import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { waIdVariants } from "@/lib/whatsapp/phone";
import type { QrEvent } from "@/lib/whatsapp/qr/types";

// Driver real com a biblioteca trocada por um socket falso: nada sai para a rede.
const sock = vi.hoisted(() => ({ current: null as never as { ev: import("node:events").EventEmitter; onWhatsApp: ReturnType<typeof import("vitest").vi.fn>; sendMessage: ReturnType<typeof import("vitest").vi.fn>; readMessages: ReturnType<typeof import("vitest").vi.fn> } }));
vi.mock("@/lib/whatsapp/qr/auth-state", () => ({ makeAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => undefined }) }));
vi.mock("@whiskeysockets/baileys", () => ({
  fetchLatestBaileysVersion: async () => ({ version: [1, 0, 0] }),
  makeWASocket: () => sock.current,
  makeCacheableSignalKeyStore: (k: unknown) => k,
  Browsers: { macOS: () => [] },
  DisconnectReason: { loggedOut: 401 },
  normalizeMessageContent: (m: unknown) => m,
}));

const now = () => Math.floor(Date.now() / 1000);
const wa = (id: string, message: unknown, ageSec = 0, fromMe = false) => ({ key: { id, remoteJid: "5571999998888@s.whatsapp.net", fromMe }, messageTimestamp: now() - ageSec, message });

async function start() {
  const { baileysDriver } = await import("@/lib/whatsapp/qr/baileys-driver");
  sock.current = { ev: new EventEmitter(), onWhatsApp: vi.fn(), sendMessage: vi.fn(async () => ({ key: { id: "OUT1" } })), readMessages: vi.fn(async () => undefined) };
  const events: QrEvent[] = [];
  const session = await baileysDriver.connect({ accountId: "a", kv: { get: async () => null, set: async () => undefined, clear: async () => undefined }, onEvent: (e) => events.push(e) });
  const upsert = (messages: unknown[], type: string) => sock.current.ev.emit("messages.upsert", { messages, type });
  const ids = (t: "message" | "history") => events.flatMap((e) => (e.type !== t ? [] : e.type === "message" ? [e.msg.id] : e.type === "history" ? e.messages.map((m) => m.id) : []));
  return { events, session, upsert, ids };
}

describe("driver Baileys (biblioteca simulada)", () => {
  it("append: recente (recebida ou enviada pelo celular) é mensagem, em ordem; antiga vira histórico", async () => {
    const t = await start();
    t.upsert([wa("novo", { conversation: "b" }, 60), wa("antes", { conversation: "a" }, 3600), wa("velho", { conversation: "c" }, 3 * 86400), wa("meu", { conversation: "d" }, 30, true)], "append");
    expect(t.ids("message")).toEqual(["antes", "novo", "meu"]);
    expect(t.ids("history")).toEqual(["velho"]);
  });

  it("leitura feita no aparelho vira evento 'read'", async () => {
    const t = await start();
    const remoteJid = "5571999998888@s.whatsapp.net";
    sock.current.ev.emit("messages.update", [{ key: { remoteJid, id: "R1", fromMe: false }, update: { status: 4 } }]);
    sock.current.ev.emit("chats.update", [{ id: remoteJid, unreadCount: 0 }, { id: remoteJid, unreadCount: 3 }, { id: remoteJid, unreadCount: null }]);
    expect(t.events).toEqual([{ type: "read", chat: "5571999998888", id: "R1" }, { type: "read", chat: "5571999998888" }]);
  });

  it("não existe caminho para mandar 'lida' pelo QR", async () => {
    const t = await start();
    expect(t.session).not.toHaveProperty("markRead");
    expect(sock.current.readMessages).not.toHaveBeenCalled();
  });

  it("reação, edição, exclusão e citação viram eventos, sem virar mensagem nova", async () => {
    const t = await start();
    t.upsert([
      wa("r1", { reactionMessage: { key: { id: "ALVO" }, text: "👍" } }),
      wa("r2", { reactionMessage: { key: { id: "ALVO" }, text: "" } }),
      wa("d1", { protocolMessage: { type: 0, key: { id: "ALVO" } } }),
      wa("e1", { protocolMessage: { type: 14, key: { id: "ALVO" }, editedMessage: { conversation: "novo texto" } } }),
      wa("outro", { protocolMessage: { type: 5, key: { id: "ALVO" } } }),
      wa("q1", { extendedTextMessage: { text: "respondendo", contextInfo: { stanzaId: "CITADA" } } }),
    ], "notify");
    const msgs = t.events.flatMap((e) => (e.type === "message" ? [e.msg] : []));
    expect(msgs.map((m) => [m.id, m.action?.kind ?? null, m.action?.value ?? null, m.quotedId ?? null])).toEqual([
      ["r1", "reaction", "👍", null], ["r2", "reaction", null, null], ["d1", "delete", null, null], ["e1", "edit", "novo texto", null], ["q1", null, null, "CITADA"],
    ]);
  });

  it("tipo desconhecido vira marcador; controle e mensagem sem conteúdo não entram", async () => {
    const t = await start();
    t.upsert([wa("x", { orderMessage: {} }), wa("poll", { pollUpdateMessage: {}, messageContextInfo: {} }), wa("vazia", undefined), wa("r", { reactionMessage: {} })], "notify");
    expect(t.ids("message")).toEqual(["x"]);
    expect(t.events[0]).toMatchObject({ type: "message", msg: { unsupported: true, text: null } });
  });

  it("envia para o JID que o WhatsApp diz existir (sem o nono dígito)", async () => {
    const t = await start();
    sock.current.onWhatsApp.mockResolvedValue([{ jid: "557199998888@s.whatsapp.net", exists: true }]);
    await t.session.sendText("5571999998888", "oi");
    expect(sock.current.sendMessage).toHaveBeenCalledWith("557199998888@s.whatsapp.net", { text: "oi" });
    sock.current.onWhatsApp.mockRejectedValue(new Error("fora"));
    await t.session.sendText("5571988887777", "oi");
    expect(sock.current.sendMessage).toHaveBeenLastCalledWith("5571988887777@s.whatsapp.net", { text: "oi" });
  });

  it("variantes do número: só celular brasileiro", () => {
    expect(waIdVariants("5571999998888")).toEqual(["5571999998888", "557199998888"]);
    expect(waIdVariants("557199998888")).toEqual(["557199998888", "5571999998888"]);
    expect(waIdVariants("14155550123")).toEqual(["14155550123"]);
    expect(waIdVariants("lid:12345")).toEqual(["lid:12345"]);
  });
});
