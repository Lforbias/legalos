/** Driver real com as bibliotecas trocadas por simulações: histórico, `@lid`, conexão, status, envio e ligações. Nada sai para a rede. */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QrEvent } from "@/lib/whatsapp/qr/types";

const h = vi.hoisted(() => ({ config: null as never, sock: null as never, download: null as never, placeCall: null as never }));
vi.mock("@/lib/whatsapp/qr/auth-state", () => ({ makeAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => undefined }) }));
vi.mock("baileys", () => ({
  fetchLatestBaileysVersion: async () => ({ version: [1, 0, 0] }),
  makeWASocket: (c: unknown) => { h.config = c as never; return h.sock; },
  makeCacheableSignalKeyStore: (k: unknown) => k,
  Browsers: { macOS: (b: string) => ["Mac OS", b] },
  DisconnectReason: { loggedOut: 401 },
  normalizeMessageContent: (m: unknown) => m,
  downloadMediaMessage: (...a: unknown[]) => (h.download as (...x: unknown[]) => unknown)(...a),
  // Protobuf de mentira: basta ir e voltar.
  proto: { WebMessageInfo: { encode: (m: unknown) => ({ finish: () => Buffer.from(JSON.stringify(m)) }), decode: (b: Buffer) => JSON.parse(b.toString()) } },
}));
vi.mock("baileys-voip", () => ({ createCallManager: () => ({}) }));
vi.mock("@/lib/whatsapp/qr/call", () => ({ placeCall: (...a: unknown[]) => (h.placeCall as (...x: unknown[]) => unknown)(...a) }));

const PN = "5571999998888";
const JID = `${PN}@s.whatsapp.net`;
const now = () => Math.floor(Date.now() / 1000);
const wa = (id: string, message: unknown, o: { age?: number; fromMe?: boolean; jid?: string } = {}) => ({ key: { id, remoteJid: o.jid ?? JID, fromMe: o.fromMe ?? false }, messageTimestamp: now() - (o.age ?? 0), message });
const text = (id: string, o?: Parameters<typeof wa>[2]) => wa(id, { conversation: id }, o);

async function start() {
  const { baileysDriver } = await import("@/lib/whatsapp/qr/baileys-driver");
  const sock = {
    ev: new EventEmitter(),
    user: { id: "5571999990000:12@s.whatsapp.net" },
    onWhatsApp: vi.fn(async () => [] as { jid: string; exists: boolean }[]),
    sendMessage: vi.fn(async () => ({ key: { id: "OUT1" } }) as { key: { id?: string } }),
    fetchMessageHistory: vi.fn(async () => "ok"),
    profilePictureUrl: vi.fn(async () => "https://foto"),
    logout: vi.fn(async () => undefined),
    end: vi.fn(),
    updateMediaMessage: vi.fn(),
  };
  h.sock = sock as never;
  h.download = vi.fn(async () => Buffer.from("arquivo")) as never;
  const events: QrEvent[] = [];
  const session = await baileysDriver.connect({ accountId: "a", kv: { get: async () => null, set: async () => undefined, clear: async () => undefined }, onEvent: (e) => events.push(e) });
  const fire = (name: string, payload: unknown) => sock.ev.emit(name, payload);
  const of = <T extends QrEvent["type"]>(t: T) => events.filter((e): e is Extract<QrEvent, { type: T }> => e.type === t);
  const historyIds = () => of("history").flatMap((e) => e.messages.map((m) => m.id));
  return { sock, events, session, fire, of, historyIds, config: () => h.config as unknown as { browser: string[]; syncFullHistory: boolean } };
}

afterEach(() => {
  delete process.env.LEGALOS_WHATSAPP_CALLS;
});

describe("driver: carga de histórico", () => {
  it("entrega o que é anterior à conexão, com os nomes da agenda, e ignora o posterior (vem como 'notify')", async () => {
    const t = await start();
    t.fire("messaging-history.set", {
      messages: [text("velha", { age: 3600 }), text("depois", { age: -60 })],
      chats: [{ id: JID, name: " Maria da Conversa " }],
      contacts: [{ id: JID, name: "Maria da Agenda" }, { id: "5571988887777@s.whatsapp.net", notify: "João" }, { id: "123@g.us", name: "Grupo" }],
    });
    expect(t.historyIds()).toEqual(["velha"]);
    expect(t.of("history")[0]!.contacts).toEqual([{ chat: PN, name: "Maria da Conversa" }, { chat: "5571988887777", name: "João" }]);
  });

  it("divide em lotes de 500 e manda os nomes só no primeiro", async () => {
    const t = await start();
    t.fire("messaging-history.set", { messages: Array.from({ length: 1201 }, (_, i) => text(`m${i}`, { age: 100 })), contacts: [{ id: JID, name: "Maria" }] });
    expect(t.of("history").map((e) => [e.messages.length, e.contacts?.length])).toEqual([[500, 1], [500, 0], [201, 0]]);
  });

  it("só nomes, sem mensagens, também chega", async () => {
    const t = await start();
    t.fire("messaging-history.set", { messages: [], contacts: [{ id: JID, name: "Maria" }] });
    expect(t.of("history")).toEqual([{ type: "history", messages: [], contacts: [{ chat: PN, name: "Maria" }] }]);
  });

  it("não repete mensagem entre cargas nem com o que já chegou pelo 'append'", async () => {
    const t = await start();
    t.fire("messages.upsert", { messages: [text("recente", { age: 60 })], type: "append" });
    const load = { messages: [text("recente", { age: 60 }), text("velha", { age: 3600 })] };
    t.fire("messaging-history.set", load);
    t.fire("messaging-history.set", load);
    expect(t.historyIds()).toEqual(["velha"]);
  });

  it("descarta mensagem sem data e sem conteúdo; mídia antiga pode ser baixada", async () => {
    const t = await start();
    t.fire("messaging-history.set", { messages: [{ ...text("semData"), messageTimestamp: 0 }, wa("vazia", undefined, { age: 100 }), wa("foto", { imageMessage: { mimetype: "image/jpeg", caption: "RG" } }, { age: 100 })] });
    expect(t.historyIds()).toEqual(["foto"]);
    const m = t.of("history")[0]!.messages[0]!;
    expect(m.media).toMatchObject({ kind: "image", mime: "image/jpeg" });
    expect(m.text).toBe("RG");
    expect((await m.media!.download()).toString()).toBe("arquivo");
  });

  it("upsert de outro tipo é ignorado", async () => {
    const t = await start();
    t.fire("messages.upsert", { messages: [text("x")], type: "prepend" });
    expect(t.events).toEqual([]);
  });
});

describe("driver: modo, arquivo guardado e resposta a pedido", () => {
  it("se apresenta como aplicativo de computador, para receber mais histórico", async () => {
    const t = await start();
    expect(t.config().browser).toEqual(["Mac OS", "Desktop"]);
    expect(t.config().syncFullHistory).toBe(true);
  });

  it("o `ref` da mensagem permite baixar o arquivo depois", async () => {
    const t = await start();
    t.fire("messaging-history.set", { messages: [wa("foto", { imageMessage: { mimetype: "image/jpeg" } }, { age: 100 })] });
    const ref = t.of("history")[0]!.messages[0]!.media!.ref!;
    expect((await t.session.downloadMedia!(ref)).toString()).toBe("arquivo");
    expect((h.download as unknown as { mock: { calls: [{ key: { id: string } }][] } }).mock.calls[0]![0].key.id).toBe("foto");
  });

  it("resposta a um pedido é marcada, mesmo vazia ou repetida", async () => {
    const t = await start();
    const load = { messages: [text("velha", { age: 3600 })] };
    t.fire("messaging-history.set", load);
    t.fire("messaging-history.set", { ...load, syncType: 6, peerDataRequestSessionId: "REQ" });
    t.fire("messaging-history.set", { messages: [], syncType: 6, peerDataRequestSessionId: "REQ2" });
    expect(t.of("history").map((e) => [e.messages.length, e.onDemand?.requestId])).toEqual([[1, undefined], [1, "REQ"], [0, "REQ2"]]);
  });

  it("devolve o identificador do pedido", async () => {
    const t = await start();
    expect(await t.session.fetchOlder!(PN, { id: "A1", fromMe: false, timestamp: new Date() }, 10)).toBe("ok");
  });
});

describe("driver: identificador oculto (@lid)", () => {
  const LID = "99887766@lid";
  const chats = (t: Awaited<ReturnType<typeof start>>) => t.of("message").map((e) => e.msg.chat);

  it("sem mapa vira lid:; depois do aviso, a mesma pessoa cai no número", async () => {
    const t = await start();
    t.fire("messages.upsert", { messages: [text("a", { jid: LID })], type: "notify" });
    t.fire("lid-mapping.update", { lid: LID, pn: JID });
    t.fire("messages.upsert", { messages: [text("b", { jid: LID })], type: "notify" });
    expect(chats(t)).toEqual(["lid:99887766", PN]);
  });

  it("aprende o par pelo histórico (mapeamentos e contatos) antes de ler as mensagens", async () => {
    const t = await start();
    t.fire("messaging-history.set", { messages: [text("a", { jid: LID, age: 100 })], lidPnMappings: [{ lid: LID, pn: JID }] });
    t.fire("messaging-history.set", { messages: [text("b", { jid: "555@lid", age: 100 })], contacts: [{ id: "555@lid", phoneNumber: "5571988887777@s.whatsapp.net" }] });
    expect(t.of("history").flatMap((e) => e.messages.map((m) => m.chat))).toEqual([PN, "5571988887777"]);
  });

  it("usa o número alternativo que vem na própria mensagem", async () => {
    const t = await start();
    const m = text("a", { jid: LID });
    t.fire("messages.upsert", { messages: [{ ...m, key: { ...m.key, remoteJidAlt: JID } }], type: "notify" });
    expect(chats(t)).toEqual([PN]);
  });
});

describe("driver: conexão e status", () => {
  it("QR, aberta (com o número sem o sufixo do aparelho) e quedas", async () => {
    const t = await start();
    t.fire("connection.update", { qr: "ABC" });
    t.fire("connection.update", { connection: "open" });
    t.fire("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
    t.fire("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 515 } } } });
    t.fire("connection.update", { connection: "close" });
    expect(t.events).toEqual([
      { type: "qr", qr: "ABC" },
      { type: "open", phone: "5571999990000" },
      { type: "close", loggedOut: true, reason: "código 401" },
      { type: "close", loggedOut: false, reason: "código 515" },
      { type: "close", loggedOut: false, reason: "conexão encerrada" },
    ]);
  });

  it("status só de mensagem nossa; sem id ou status desconhecido é ignorado", async () => {
    const t = await start();
    const up = (id: string | null, status: number, fromMe = true) => ({ key: { id, remoteJid: JID, fromMe }, update: { status } });
    t.fire("messages.update", [up("a", 2), up("b", 3), up("c", 4), up("d", 0), up("e", 1), up(null, 3), up("f", 3, false)]);
    expect(t.of("status").map((e) => [e.id, e.status])).toEqual([["a", "sent"], ["b", "delivered"], ["c", "read"], ["d", "failed"]]);
    expect(t.of("read")).toEqual([]);
  });

  it("fechada pelo sistema, não emite mais nada", async () => {
    const t = await start();
    t.session.close();
    t.fire("connection.update", { connection: "open" });
    expect(t.sock.end).toHaveBeenCalled();
    expect(t.events).toEqual([]);
  });

  it("sair (logout) avisa o aparelho e não vira queda", async () => {
    const t = await start();
    await t.session.logout();
    t.fire("connection.update", { connection: "close" });
    expect(t.sock.logout).toHaveBeenCalled();
    expect(t.events).toEqual([]);
  });
});

describe("driver: envio e pedido de mensagens antigas", () => {
  const media = { buffer: Buffer.from("x"), mime: "application/pdf", filename: "peca.pdf", caption: "segue" };

  it("monta cada tipo de mídia", async () => {
    const t = await start();
    await t.session.sendMedia(PN, { ...media, kind: "document" });
    await t.session.sendMedia(PN, { ...media, kind: "image", mime: "image/png" });
    await t.session.sendMedia(PN, { ...media, kind: "video", mime: "video/mp4", caption: null });
    await t.session.sendMedia(PN, { ...media, kind: "audio", mime: "audio/mpeg" });
    await t.session.sendMedia(PN, { ...media, kind: "audio", mime: "audio/ogg", voice: true });
    expect((t.sock.sendMessage.mock.calls as unknown as [string, unknown][]).map((c) => c[1])).toEqual([
      { document: media.buffer, mimetype: "application/pdf", fileName: "peca.pdf", caption: "segue" },
      { image: media.buffer, caption: "segue" },
      { video: media.buffer, caption: undefined },
      { audio: media.buffer, mimetype: "audio/mpeg" },
      { audio: media.buffer, mimetype: "audio/ogg; codecs=opus", ptt: true },
    ]);
  });

  it("sem confirmação do WhatsApp, o envio falha", async () => {
    const t = await start();
    t.sock.sendMessage.mockResolvedValue({ key: {} });
    await expect(t.session.sendText(PN, "oi")).rejects.toThrow("não confirmou");
    await expect(t.session.sendMedia(PN, { ...media, kind: "document" })).rejects.toThrow("não confirmou");
  });

  it("pede mensagens anteriores com a chave da mais antiga, no máximo 50", async () => {
    const t = await start();
    const at = new Date("2026-01-02T03:04:05Z");
    await t.session.fetchOlder!(PN, { id: "A1", fromMe: true, timestamp: at }, 500);
    expect(t.sock.fetchMessageHistory).toHaveBeenCalledWith(50, { remoteJid: JID, fromMe: true, id: "A1" }, at.getTime() / 1000);
  });
});

describe("driver: ligações", () => {
  const offer = (status: string, o: Record<string, unknown> = {}) => ({ id: "c1", chatId: JID, from: JID, status, date: new Date(), isVideo: false, ...o });

  it("repassa a ligação recebida; ignora grupo e status desconhecido", async () => {
    const t = await start();
    t.fire("call", [offer("offer"), offer("timeout", { isVideo: true }), offer("offer", { isGroup: true }), offer("relaylatency"), offer("offer", { chatId: "5@g.us", from: "5@g.us" })]);
    expect(t.of("call").map((e) => [e.call.chat, e.call.status, e.call.video])).toEqual([[PN, "offer", false], [PN, "timeout", true]]);
  });

  it("sem LEGALOS_WHATSAPP_CALLS não existe ligação de saída", async () => {
    const t = await start();
    expect(t.session.call).toBeUndefined();
  });

  it("a ligação que fizemos não vira ligação recebida, e não sai outra para o mesmo contato", async () => {
    process.env.LEGALOS_WHATSAPP_CALLS = "1";
    const t = await start();
    const handle = { say: vi.fn(), listen: vi.fn(), ended: () => false, hangup: vi.fn(async () => undefined) };
    h.placeCall = vi.fn(async () => handle) as never;
    const open = (await t.session.call!(PN))!;
    t.fire("call", [offer("ringing")]);
    await expect(t.session.call!(PN)).rejects.toThrow("Já há uma ligação");
    await open.hangup();
    t.fire("call", [offer("terminate")]); // aviso de encerramento atrasado
    expect(handle.hangup).toHaveBeenCalled();
    expect(t.of("call")).toEqual([]);
    vi.spyOn(Date, "now").mockReturnValue(new Date().getTime() + 31_000);
    t.fire("call", [offer("offer")]);
    vi.restoreAllMocks();
    expect(t.of("call")).toHaveLength(1);
  });

  it("não atendida ou com erro devolve o controle (não fica presa em andamento)", async () => {
    process.env.LEGALOS_WHATSAPP_CALLS = "1";
    const t = await start();
    h.placeCall = vi.fn(async () => null) as never;
    expect(await t.session.call!(PN)).toBeNull();
    h.placeCall = vi.fn(async () => { throw new Error("sem rede"); }) as never;
    vi.spyOn(Date, "now").mockReturnValue(new Date().getTime() + 31_000);
    await expect(t.session.call!(PN)).rejects.toThrow("sem rede");
    vi.restoreAllMocks();
  });
});
