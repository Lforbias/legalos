import { logger } from "@/lib/logging/logger";
import { waIdVariants } from "../phone";
import { makeAuthState } from "./auth-state";
import { placeCall } from "./call";
import { chatFromKey, statusFromProto } from "./jid";
import { jidOfChat, type MediaKind, type OutMedia, type QrDriver, type QrEvent, type QrInbound, type QrSession } from "./types";

/**
 * Driver REAL (biblioteca Baileys, protocolo do WhatsApp Web). Escrito a partir da documentação/tipos da biblioteca e NUNCA
 * testado contra o WhatsApp de verdade neste ambiente. A biblioteca quebra de tempos em tempos quando o WhatsApp muda o protocolo.
 */
const KINDS: [string, MediaKind][] = [["imageMessage", "image"], ["documentMessage", "document"], ["audioMessage", "audio"], ["videoMessage", "video"], ["stickerMessage", "sticker"]];
/** Recebida enquanto a sessão estava caída (chega como "append") e ainda dentro deste prazo: conta como mensagem nova. */
const RECENT_APPEND_MS = 24 * 60 * 60_000;
/** Conteúdo só de controle (chaves, votos, fixar, reagir): não é mensagem para a equipe. */
const CONTROL_ONLY = new Set(["senderKeyDistributionMessage", "messageContextInfo", "encReactionMessage", "pollUpdateMessage", "pinInChatMessage", "keepInChatMessage"]);

/** Valores do protocolo (`Message.ProtocolMessage.Type`). */
const REVOKE = 0;
const MESSAGE_EDIT = 14;
/** `HistorySync.HistorySyncType.ON_DEMAND`: resposta a `fetchMessageHistory`. */
const HISTORY_ON_DEMAND = 6;

/** Reação, exclusão ("apagar para todos") ou edição. Outras mensagens de protocolo são ignoradas. */
function actionOf(content: Record<string, unknown>): QrInbound["action"] | null {
  const reaction = content.reactionMessage as { key?: { id?: string | null }; text?: string | null } | undefined;
  if (reaction) return reaction.key?.id ? { kind: "reaction", target: reaction.key.id, value: reaction.text || null } : null;
  const p = content.protocolMessage as { type?: number | null; key?: { id?: string | null }; editedMessage?: Record<string, unknown> | null } | undefined;
  if (!p?.key?.id) return null;
  if ((p.type ?? REVOKE) === REVOKE) return { kind: "delete", target: p.key.id, value: null };
  if (p.type !== MESSAGE_EDIT || !p.editedMessage) return null;
  const e = p.editedMessage as Record<string, { text?: string; caption?: string } | string | undefined>;
  const part = (k: string) => (typeof e[k] === "object" ? (e[k] as { text?: string; caption?: string }) : undefined);
  const value = (typeof e.conversation === "string" && e.conversation) || part("extendedTextMessage")?.text || part("imageMessage")?.caption || part("videoMessage")?.caption || part("documentMessage")?.caption;
  return value ? { kind: "edit", target: p.key.id, value } : null;
}

export const baileysDriver: QrDriver = {
  async connect({ accountId, kv, onEvent }) {
    const B = await import("baileys");
    const pino = (await import("pino")).default;
    const silent = pino({ level: "silent" });
    const { state, saveCreds } = await makeAuthState(kv, B as never);
    let version: [number, number, number] | undefined;
    try {
      version = (await B.fetchLatestBaileysVersion()).version as [number, number, number];
    } catch {
      /* usa a versão embutida na biblioteca */
    }
    const syncStartedAt = Math.floor(Date.now() / 1000) * 1000;
    const sock = B.makeWASocket({
      auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore(state.keys, silent) },
      ...(version ? { version } : {}),
      logger: silent,
      // "Desktop" faz o WhatsApp mandar mais histórico que a um navegador. Vale a partir do próximo pareamento.
      browser: B.Browsers.macOS("Desktop"),
      markOnlineOnConnect: false,
      syncFullHistory: true,
      shouldSyncHistoryMessage: () => true,
      generateHighQualityLinkPreview: false,
    });
    let closed = false;
    const emit = (e: QrEvent) => {
      if (!closed) onEvent(e);
    };
    sock.ev.on("creds.update", () => void saveCreds().catch((e) => logger.error("whatsapp.qr_creds_save_failed", { error: String(e) })));
    sock.ev.on("connection.update", (u) => {
      if (u.qr) emit({ type: "qr", qr: u.qr });
      if (u.connection === "open") emit({ type: "open", phone: sock.user?.id ? sock.user.id.split("@")[0]!.split(":")[0]!.replace(/\D/g, "") : null });
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        emit({ type: "close", loggedOut: code === B.DisconnectReason.loggedOut, reason: code ? `código ${code}` : "conexão encerrada" });
      }
    });
    // Ligação que NÓS fizemos não vira "ligação recebida/perdida" na conversa.
    const calling = new Map<string, number>();
    let callManager: unknown = null;
    sock.ev.on("call", calls=>{
      for(const c of calls){
        if(c.isGroup||!["offer","ringing","accept","reject","timeout","terminate"].includes(c.status))continue;
        const chat=chatFromKey({remoteJid:c.chatId||c.from,remoteJidAlt:c.callerPn});if(!chat)continue;
        if((calling.get(chat)??0)>Date.now())continue;
        emit({type:"call",call:{id:c.id,chat,status:c.status as "offer"|"ringing"|"accept"|"reject"|"timeout"|"terminate",video:!!c.isVideo,at:c.date}});
      }
    });
    sock.ev.on("messages.update", (list) => {
      for (const { key, update } of list) {
        if (!key.id) continue;
        const s = statusFromProto(update.status as number | undefined);
        if (!s) continue;
        if (key.fromMe) emit({ type: "status", id: key.id, status: s });
        else if (s === "read") {
          // Aviso de leitura de outro aparelho do próprio escritório sobre uma mensagem recebida.
          const chat = chatFromKey(keyOf({ remoteJid: key.remoteJid }));
          if (chat) emit({ type: "read", chat, id: key.id });
        }
      }
    });
    sock.ev.on("chats.update", (list) => {
      for (const c of list) {
        if (c.unreadCount !== 0 || !c.id) continue;
        const chat = chatFromKey(keyOf({ remoteJid: c.id }));
        if (chat) emit({ type: "read", chat });
      }
    });
    /** Identificador oculto (@lid) → número, aprendido no histórico e nos avisos do WhatsApp: evita a mesma pessoa em duas conversas. */
    const lidToPn = new Map<string, string>();
    const learnLid = (lid?: string | null, pn?: string | null) => {
      if (lid?.endsWith("@lid") && pn?.endsWith("@s.whatsapp.net")) lidToPn.set(lid.split("@")[0]!.split(":")[0]!, pn);
    };
    sock.ev.on("lid-mapping.update", ({ lid, pn }) => learnLid(lid, pn));
    const keyOf = (k: { remoteJid?: string | null; remoteJidAlt?: string | null }) => {
      const jid = k.remoteJid;
      if (jid?.endsWith("@lid") && !k.remoteJidAlt?.endsWith("@s.whatsapp.net")) {
        const pn = lidToPn.get(jid.split("@")[0]!.split(":")[0]!);
        if (pn) return { remoteJid: jid, remoteJidAlt: pn };
      }
      return k;
    };

    /** A mensagem inteira em protobuf: é o que permite baixar o arquivo mais tarde. */
    const mediaRef = (m: import("baileys").WAMessage) => {
      try {
        return Buffer.from(B.proto.WebMessageInfo.encode(m as never).finish()).toString("base64");
      } catch {
        return undefined;
      }
    };
    const download = async (m: import("baileys").WAMessage) => (await B.downloadMediaMessage(m, "buffer", {}, { logger: silent, reuploadRequest: sock.updateMediaMessage })) as Buffer;

    function readMessage(m: import("baileys").WAMessage, historical = false): QrInbound | null {
      try {
        const chat = chatFromKey(keyOf(m.key as { remoteJid?: string | null; remoteJidAlt?: string | null }));
        if (!chat || !m.key.id) return null;
        const content = m.message ? (B.normalizeMessageContent(m.message) as Record<string, unknown> | undefined) : undefined;
        if (!content) {
          // Sem marcador de propósito: se não foi possível decifrar, o WhatsApp reenvia com o mesmo id e o conteúdo se perderia como repetido.
          if (!historical && !m.key.fromMe) logger.warn("whatsapp.qr_message_without_content", { messageId: m.key.id, stubType: m.messageStubType ?? null });
          return null;
        }
        if (content.protocolMessage || content.reactionMessage) {
          const action = actionOf(content);
          const at = Number(m.messageTimestamp ?? 0);
          if (!action || (historical && !(at > 0))) return null;
          return { id: m.key.id, chat, fromMe: !!m.key.fromMe, name: null, text: null, timestamp: at > 0 ? new Date(at * 1000) : new Date(), media: null, action };
        }
        const keys = Object.keys(content).filter((k) => content[k] != null);
        if (keys.every((k) => CONTROL_ONLY.has(k))) {
          if (!historical) logger.info("whatsapp.qr_control_message", { types: keys.join(",") });
          return null;
        }
        let unsupported = false;
        let text: string | null = null;
        let media: QrInbound["media"] = null;
        const kind = KINDS.find(([k]) => content[k]);
        if (kind) {
          const x = content[kind[0]] as { mimetype?: string; fileName?: string; caption?: string };
          text = x.caption ?? null;
          media = { kind: kind[1], mime: x.mimetype ?? null, filename: x.fileName ?? null, ref: mediaRef(m), download: () => download(m) };
        } else if (typeof content.conversation === "string") text = content.conversation;
        else if (content.extendedTextMessage) text = (content.extendedTextMessage as { text?: string }).text ?? null;
        else if (content.contactMessage) text = `Contato: ${(content.contactMessage as { displayName?: string }).displayName ?? "—"}`;
        else if (content.pollCreationMessage || content.pollCreationMessageV3) text = `Enquete: ${((content.pollCreationMessage ?? content.pollCreationMessageV3) as { name?: string }).name ?? ""}`;
        else if (content.buttonsResponseMessage) text = (content.buttonsResponseMessage as { selectedDisplayText?: string }).selectedDisplayText ?? null;
        else if (content.listResponseMessage) text = (content.listResponseMessage as { title?: string }).title ?? null;
        else if (content.locationMessage) {
          const l = content.locationMessage as { degreesLatitude?: number; degreesLongitude?: number };
          text = `Localização: ${l.degreesLatitude}, ${l.degreesLongitude}`;
        } else {
          unsupported = true;
          logger.info("whatsapp.qr_unsupported_type", { types: keys.join(",") });
        }
        const ts = typeof m.messageTimestamp === "number" ? m.messageTimestamp : Number(m.messageTimestamp ?? 0);
        if (historical && (!Number.isFinite(ts) || ts <= 0)) return null;
        const quotedId = Object.values(content).map((v) => (v as { contextInfo?: { stanzaId?: string | null } } | null)?.contextInfo?.stanzaId).find(Boolean);
        return { id: m.key.id, chat, fromMe: !!m.key.fromMe, name: m.key.fromMe ? null : (m.pushName ?? null), text, timestamp: ts > 0 ? new Date(ts * 1000) : new Date(), media, ...(quotedId ? { quotedId } : {}), ...(unsupported ? { unsupported } : {}) };
      } catch (e) {
        logger.warn("whatsapp.qr_message_skipped", { error: e instanceof Error ? e.message : String(e) });
        return null;
      }
    }

    // "notify" = mensagem nova (aciona atendimento). "append" = sincronizada depois: as recentes, recebidas ou enviadas pelo celular,
    // saem em ordem como mensagem; as antigas como histórico (o serviço ainda promove o que for posterior à última conhecida).
    const historicalIds = new Set<string>();
    const emitHistory = (messages: import("baileys").WAMessage[], contacts: { chat: string; name: string }[] = [], onDemand?: { requestId: string | null }) => {
      const batch: QrInbound[] = [];
      for (const message of messages) {
        const parsed = readMessage(message, true);
        // Pedido da equipe é entregue mesmo repetido: serve para recuperar arquivo que faltou.
        if (!parsed || (!onDemand && historicalIds.has(parsed.id))) continue;
        historicalIds.add(parsed.id);
        batch.push(parsed);
      }
      // Em lotes, para a fila de gravação não segurar milhares de mensagens de uma vez.
      for (let i = 0; i < batch.length; i += 500) emit({ type: "history", messages: batch.slice(i, i + 500), contacts: i === 0 ? contacts : [], ...(onDemand ? { onDemand } : {}) });
      if (!batch.length && (contacts.length || onDemand)) emit({ type: "history", messages: [], contacts, ...(onDemand ? { onDemand } : {}) });
    };

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      let fresh = messages;
      if (type === "append") {
        const since = Date.now() - RECENT_APPEND_MS;
        const isRecent = (m: (typeof messages)[number]) => Number(m.messageTimestamp ?? 0) * 1000 >= since;
        fresh = messages.filter(isRecent).sort((a, b) => Number(a.messageTimestamp) - Number(b.messageTimestamp));
        emitHistory(messages.filter((m) => !isRecent(m)));
      }
      for (const message of fresh) {
        const msg = readMessage(message);
        if (!msg) continue;
        if (type === "append") historicalIds.add(msg.id); // não entra de novo pelo histórico
        emit({ type: "message", msg });
      }
    });

    sock.ev.on("messaging-history.set", ({ messages, contacts, chats, lidPnMappings, syncType, peerDataRequestSessionId }) => {
      for (const x of lidPnMappings ?? []) learnLid(x.lid, x.pn);
      for (const c of contacts ?? []) learnLid(c.lid ?? c.id, c.phoneNumber ?? (c.id?.endsWith("@s.whatsapp.net") ? c.id : null));
      const names = new Map<string, string>();
      for (const c of chats ?? []) {
        const chat = c.id ? chatFromKey(keyOf({ remoteJid: c.id })) : null;
        if (chat && c.name?.trim()) names.set(chat, c.name.trim());
      }
      for (const c of contacts ?? []) {
        const chat = chatFromKey(keyOf({ remoteJid: c.id, remoteJidAlt: c.phoneNumber }));
        const name = (c.name ?? c.notify ?? c.verifiedName)?.trim();
        if (chat && name && !names.has(chat)) names.set(chat, name);
      }
      // Mensagens com data posterior ao início da conexão chegam também como "notify"; o resto é histórico.
      emitHistory(messages.filter((m) => Number(m.messageTimestamp ?? 0) * 1000 < syncStartedAt), [...names].map(([chat, name]) => ({ chat, name })), Number(syncType) === HISTORY_ON_DEMAND ? { requestId: peerDataRequestSessionId ?? null } : undefined);
    });

    // O número do cadastro pode ter (ou não) o nono dígito: pergunta ao WhatsApp qual é o JID que existe.
    const jids = new Map<string, string>();
    const resolveJid = async (chat: string) => {
      const asked = jidOfChat(chat);
      if (chat.startsWith("lid:")) return asked;
      const known = jids.get(chat);
      if (known) return known;
      try {
        const found = (await sock.onWhatsApp(...waIdVariants(chat).map(jidOfChat)))?.filter((r) => r.exists) ?? [];
        const jid = (found.find((r) => r.jid === asked) ?? found[0])?.jid;
        if (!jid) return asked;
        jids.set(chat, jid);
        return jid;
      } catch (e) {
        logger.warn("whatsapp.qr_jid_lookup_failed", { error: e instanceof Error ? e.message : String(e) });
        return asked;
      }
    };

    const session: QrSession = {
      ...(process.env.LEGALOS_WHATSAPP_CALLS === "1"
        ? {
            async call(chat: string) {
              if ((calling.get(chat) ?? 0) > Date.now()) throw new Error("Já há uma ligação em andamento.");
              calling.set(chat, Date.now() + 15 * 60_000);
              const done = () => calling.set(chat, Date.now() + 30_000); // avisos de encerramento ainda chegam depois
              try {
                const V = await import("baileys-voip");
                callManager ??= V.createCallManager(sock as never);
                const handle = await placeCall(V, callManager as never, await resolveJid(chat));
                if (!handle) {
                  done();
                  return null;
                }
                return { ...handle, hangup: () => handle.hangup().finally(done) };
              } catch (e) {
                done();
                throw e;
              }
            },
          }
        : {}),
      profilePictureUrl: (chat) => sock.profilePictureUrl(jidOfChat(chat), "preview", 4000),
      async sendText(chat, body) {
        const r = await sock.sendMessage(await resolveJid(chat), { text: body });
        if (!r?.key.id) throw new Error("O WhatsApp não confirmou o envio.");
        return r.key.id;
      },
      async sendMedia(chat, m: OutMedia) {
        const jid = await resolveJid(chat);
        const cap = m.caption ?? undefined;
        const content = m.kind === "image" ? { image: m.buffer, caption: cap } : m.kind === "video" ? { video: m.buffer, caption: cap } : m.kind === "audio" ? (m.voice ? { audio: m.buffer, mimetype: "audio/ogg; codecs=opus", ptt: true } : { audio: m.buffer, mimetype: m.mime }) : { document: m.buffer, mimetype: m.mime, fileName: m.filename, caption: cap };
        const r = await sock.sendMessage(jid, content);
        if (!r?.key.id) throw new Error("O WhatsApp não confirmou o envio.");
        return r.key.id;
      },
      async fetchOlder(chat, oldest, count) {
        const jid = await resolveJid(chat);
        return await sock.fetchMessageHistory(Math.min(50, Math.max(1, count)), { remoteJid: jid, fromMe: oldest.fromMe, id: oldest.id }, Math.floor(oldest.timestamp.getTime() / 1000));
      },
      async downloadMedia(ref) {
        return download(B.proto.WebMessageInfo.decode(Buffer.from(ref, "base64")) as never);
      },
      async logout() {
        closed = true;
        await sock.logout().catch(() => undefined);
      },
      close() {
        closed = true;
        try {
          sock.end(undefined);
        } catch {
          /* já fechado */
        }
      },
    };
    void accountId;
    return session;
  },
};
