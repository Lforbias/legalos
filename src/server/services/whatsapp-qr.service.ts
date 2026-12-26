import { applyMessageEvent } from "./chat-message-events.service";
import { clearDown, markDown, watchDown } from "./whatsapp-connection.service";
import { conversationVisibility } from "./chat-visibility";
import { ingestQrCall } from "./chat-calls.service";
import QRCode from "qrcode";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { openBytes, sealBytes } from "@/lib/security/pfx";
import { waIdVariants } from "@/lib/whatsapp/phone";
import { getQrDriver } from "@/lib/whatsapp/qr";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import type { AuthKv, QrEvent, QrInbound } from "@/lib/whatsapp/qr/types";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertMfaEnabled } from "./mfa.service";
import { applyStatusUpdate, findContactConversation, ingestHistoricalMessage, ingestMessage } from "./whatsapp-ingest.service";
import { requireCertKey } from "./whatsapp-auth";
import { drainHistory, enqueueHistory, sealText } from "./whatsapp-history-queue";
import { fetchPendingMedia } from "./whatsapp-media.service";
import { qrMessageId } from "./whatsapp-transport";

const MAX_BACKOFF_MS = 60_000;
const CRED = "creds";
/** Acima disto a mensagem é "atrasada": robô, ausência e automações não respondem. */
const AUTO_REPLY_MAX_AGE_MS = 5 * 60_000;
/** Até onde uma mensagem sincronizada depois ainda conta como "chegou enquanto estava fora". */
const MISSED_WINDOW_MS = 7 * 86_400_000;

/** "Sincronizado até": o que vier depois disto pode ter se perdido numa queda. Fica junto das chaves da sessão. */
const SYNC_KEY = "legalos.synced-until";
/** Só depois deste tempo conectado dá para considerar que o atrasado já chegou. */
const settleMs = () => Math.max(50, Number(process.env.WHATSAPP_QR_SYNC_SETTLE_MS ?? 10 * 60_000));

function stopSyncMark(live: LiveEntry) {
  if (live.syncTimer) clearInterval(live.syncTimer);
  live.syncTimer = null;
}

/** A cada intervalo conectado, a marca avança para o intervalo ANTERIOR (uma queda ainda não percebida fica coberta). */
async function startSyncMark(accountId: string, live: LiveEntry) {
  stopSyncMark(live);
  const kv = dbKv(accountId);
  let previous = new Date();
  live.syncTimer = setInterval(() => {
    const value = previous;
    previous = new Date();
    void kv.set([[SYNC_KEY, value.toISOString()]]).catch((e) => logger.warn("whatsapp.qr_sync_mark_failed", { accountId, error: e instanceof Error ? e.message : String(e) }));
  }, settleMs());
  live.syncTimer.unref?.();
  if (!(await kv.get(SYNC_KEY))) await kv.set([[SYNC_KEY, previous.toISOString()]]);
}

/** Lido antes de ligar o socket. Sem marca gravada, vale a última mensagem conhecida (e ela passa a ser a marca). */
async function syncedUntil(accountId: string): Promise<Date | null> {
  const kv = dbKv(accountId);
  const stored = await kv.get(SYNC_KEY);
  if (stored) return new Date(stored);
  const last = await lastSeen(accountId);
  if (last) await kv.set([[SYNC_KEY, last.toISOString()]]);
  return last;
}

/** Estado de autenticação da sessão no banco, cifrado com a chave do cofre. */
function dbKv(accountId: string): AuthKv {
  const key = requireCertKey();
  const seal = (v: string) => sealBytes(Buffer.from(v, "utf8"), key);
  return {
    async get(k) {
      const r = await db.whatsappQrAuth.findUnique({ where: { accountId_key: { accountId, key: k } }, select: { valueEnc: true } });
      return r ? openBytes(r.valueEnc, key).toString("utf8") : null;
    },
    async set(entries) {
      await db.$transaction(
        entries.map(([k, v]) =>
          v === null
            ? db.whatsappQrAuth.deleteMany({ where: { accountId, key: k } })
            : db.whatsappQrAuth.upsert({ where: { accountId_key: { accountId, key: k } }, create: { accountId, key: k, valueEnc: seal(v) }, update: { valueEnc: seal(v), updatedAt: new Date() } }),
        ),
      );
    },
    async clear() {
      await db.whatsappQrAuth.deleteMany({ where: { accountId } });
    },
  };
}

const setState = (accountId: string, data: Record<string, unknown>) => db.whatsappAccount.updateMany({ where: { id: accountId, provider: "QR" }, data: { qrUpdatedAt: new Date(), ...data } });

/** Hora da mensagem mais recente que este número já conhece (nulo num número recém-pareado: tudo é importação). */
async function lastSeen(accountId: string): Promise<Date | null> {
  const acc = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { organizationId: true } });
  if (!acc) return null;
  const last = await db.whatsappMessage.findFirst({ where: { organizationId: acc.organizationId, waMessageId: { startsWith: `qr:${accountId}:` }, direction: { in: ["IN", "OUT"] } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  return last?.createdAt ?? null;
}

const isMissed = (since: Date | null, at: Date) => !!since && at >= since && at.getTime() >= Date.now() - MISSED_WINDOW_MS;

/** O escritório leu no celular: baixa as não lidas (só o que veio até a mensagem lida, quando ela é informada). */
async function ingestRead(accountId: string, chat: string, id?: string) {
  const conv = await findContactConversation(accountId, chat);
  if (!conv) return;
  let remaining = 0;
  if (id) {
    const read = await db.whatsappMessage.findFirst({ where: { waMessageId: qrMessageId(accountId, id), conversationId: conv.id }, select: { createdAt: true } });
    if (!read) return;
    remaining = await db.whatsappMessage.count({ where: { conversationId: conv.id, direction: "IN", historical: false, createdAt: { gt: read.createdAt } } });
  }
  await db.whatsappConversation.updateMany({ where: { id: conv.id, unreadCount: { gt: remaining } }, data: { unreadCount: remaining } });
}

async function toIngest(accountId: string, msg: QrInbound, missed = false) {
  const acc = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { id: true, organizationId: true, awayEnabled: true, awayMessage: true, openFrom: true, openUntil: true, openDays: true, provider: true, enabled: true } });
  if (!acc || acc.provider !== "QR" || !acc.enabled) return;
  if (msg.action) return applyMessageEvent(acc, eventOf(accountId, msg));
  const media = msg.media;
  await ingestMessage(acc, {
    waMessageId: qrMessageId(accountId, msg.id), waId: msg.chat, contactName: msg.name, type: msg.unsupported ? "unsupported" : media ? media.kind : "text", text: msg.text, timestamp: msg.timestamp, fromMe: msg.fromMe,
    noAutoReply: missed || Date.now() - msg.timestamp.getTime() > AUTO_REPLY_MAX_AGE_MS,
    replyTo: msg.quotedId ? qrMessageId(accountId, msg.quotedId) : null,
    recovered: missed,
    media: mediaOf(msg),
  });
}

/** `ref` cifrado: com ele o arquivo pode ser baixado depois, inclusive após reiniciar. */
function mediaOf({ media }: QrInbound) {
  return media ? { mime: media.mime, filename: media.filename, ref: media.ref ? sealText(media.ref) : null, fetch: async () => ({ buffer: await media.download(), mime: media.mime ?? "application/octet-stream" }) } : null;
}

const eventOf = (accountId: string, msg: QrInbound) => ({ ...msg.action!, target: qrMessageId(accountId, msg.action!.target), at: msg.timestamp, fromMe: msg.fromMe, waId: msg.chat });

type LiveEntry = NonNullable<ReturnType<typeof liveSessions.get>>;

/** Quanto a fila de recepção espera o envio em andamento para reconhecer o eco dele. */
const echoWaitMs = () => Math.max(0, Number(process.env.WHATSAPP_QR_ECHO_WAIT_MS ?? 10_000));

/**
 * Processa a mensagem, a menos que seja eco de um envio deste processo. Se o envio em andamento demorar, a fila segue e
 * só esta mensagem (enviada pelo próprio número) volta a ela quando o envio terminar.
 */
async function unlessEcho(live: LiveEntry, sending: Promise<unknown>, msg: QrInbound, run: () => Promise<unknown>): Promise<void> {
  if (!msg.fromMe) return void (await run());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = await Promise.race([sending.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(r, echoWaitMs(), false)))]);
  clearTimeout(timer);
  const process = async () => {
    if (!live.sentIds.has(msg.id)) await run();
  };
  if (finished) return process();
  void sending.then(() => {
    live.events = live.events.then(process).catch((err) => logger.error("whatsapp.qr_ingest_failed", { error: err instanceof Error ? err.message : String(err) }));
  });
}

async function handleEvent(accountId: string, live: NonNullable<ReturnType<typeof liveSessions.get>>, e: QrEvent): Promise<void> {
  if (live.stopped) return;
  if (e.type === "qr") {
    await setState(accountId, { qrState: "QR", qrCode: e.qr, lastMessage: "Aguardando a leitura do QR-Code." });
  } else if (e.type === "open") {
    live.attempts = 0;
    await startSyncMark(accountId, live);
    await setState(accountId, { qrState: "CONNECTED", qrCode: null, qrPhone: e.phone, displayPhone: e.phone, lastStatus: "OK", lastMessage: "Conectado por QR-Code (conexão não oficial).", lastCheckAt: new Date() });
    await clearDown(accountId);
    startWork(accountId, live);
  } else if (e.type === "close") {
    stopSyncMark(live);
    if (live.workTimer) clearInterval(live.workTimer);
    live.session?.close();
    live.session = null;
    if (e.loggedOut) {
      live.stopped = true;
      liveSessions.delete(accountId);
      await dbKv(accountId).clear();
      await markDown(accountId);
      await setState(accountId, { qrState: "DISCONNECTED", qrCode: null, lastStatus: "ERROR", lastMessage: "O WhatsApp foi desconectado (a sessão saiu do aparelho). Leia o QR-Code novamente." });
      await watchDown(accountId, "logout");
    } else {
      await scheduleReconnect(accountId, live, e.reason);
    }
  } else if(e.type==="call"){
    live.events=live.events.then(()=>ingestQrCall(accountId,e.call)).then(()=>undefined).catch(()=>logger.error("whatsapp.qr_call_failed",{accountId}));
  } else if (e.type === "message") {
    // Em fila por conta: mantém a ordem das mensagens. Um envio nosso em andamento termina antes, para o eco ser reconhecido.
    const sending = live.inflight;
    live.events = live.events.then(() => unlessEcho(live, sending, e.msg, () => toIngest(accountId, e.msg))).catch((err) => logger.error("whatsapp.qr_ingest_failed", { error: err instanceof Error ? err.message : String(err) }));
  } else if (e.type === "read") {
    live.events = live.events.then(() => ingestRead(accountId, e.chat, e.id)).catch((err) => logger.error("whatsapp.qr_read_failed", { accountId, error: err instanceof Error ? err.message : String(err) }));
  } else if (e.type === "history") {
    // Grava primeiro (o WhatsApp não reenvia), processa depois.
    const persisted = enqueueHistory(accountId, e.messages, e.contacts ?? [], (m) => isMissed(live.since, m.timestamp));
    persisted.catch((err) => logger.error("whatsapp.qr_history_enqueue_failed", { accountId, error: err instanceof Error ? err.message : String(err) }));
    processQueue(accountId, live, persisted);
    // Nome salvo na agenda do celular: só preenche conversas sem nome (não sobrescreve o que a equipe ajustou).
    const events = live.events;
    live.history = live.history.then(async () => {
      await events;
      for (const c of e.contacts ?? []) {
        await db.whatsappConversation.updateMany({ where: { accountId, waId: { in: waIdVariants(c.chat) }, contactName: null }, data: { contactName: c.name.slice(0, 200) } }).catch(() => undefined);
      }
      if (e.onDemand) answerOlderRequest(accountId, e.onDemand.requestId, e.messages.map((m) => m.chat));
    });
  } else if (e.type === "status") {
    const acc = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { organizationId: true } });
    if (acc) await applyStatusUpdate(acc.organizationId, qrMessageId(accountId, e.id), e.status, null);
  }
}

/**
 * Processa a fila gravada. O que chegou enquanto a sessão estava fora segue a MESMA fila das mensagens ao vivo, como
 * mensagem nova (sem resposta automática); o resto é histórico. Os arquivos vêm depois, em fila própria.
 */
function processQueue(accountId: string, live: LiveEntry, ready: Promise<unknown> = Promise.resolve()) {
  const sending = live.inflight;
  const fail = (err: unknown) => logger.error("whatsapp.qr_history_failed", { accountId, error: err instanceof Error ? err.message : String(err) });
  const stopped = () => live.stopped;
  live.events = live.events.then(async () => {
    await ready;
    await drainHistory(accountId, true, stopped, (msg) => unlessEcho(live, sending, msg, () => toIngest(accountId, msg, true)));
  }).catch(fail);
  const events = live.events;
  live.history = live.history.then(async () => {
    await ready;
    const account = await db.whatsappAccount.findFirst({ where: { id: accountId, provider: "QR", enabled: true }, select: { id: true, organizationId: true } });
    if (!account) return;
    await drainHistory(accountId, false, stopped, (msg) =>
      unlessEcho(live, sending, msg, () => msg.action ? applyMessageEvent(account, eventOf(accountId, msg)) : ingestHistoricalMessage(account, {
        waMessageId: qrMessageId(accountId, msg.id),
        waId: msg.chat,
        contactName: msg.name,
        type: msg.unsupported ? "unsupported" : msg.media?.kind ?? "text",
        text: msg.text,
        timestamp: msg.timestamp,
        fromMe: msg.fromMe,
        replyTo: msg.quotedId ? qrMessageId(accountId, msg.quotedId) : null,
        media: mediaOf(msg),
      })));
  }).catch(fail);
  const history = live.history;
  live.media = live.media.then(async () => {
    await Promise.all([events, history]);
    await fetchPendingMedia(accountId);
  }).catch(fail);
}

/** Retoma, de tempos em tempos, o que falhou. */
function startWork(accountId: string, live: LiveEntry) {
  if (live.workTimer) clearInterval(live.workTimer);
  live.workTimer = setInterval(() => { if (live.session) processQueue(accountId, live); }, Math.max(50, Number(process.env.WHATSAPP_QR_WORK_MS ?? 60_000)));
  live.workTimer.unref?.();
  processQueue(accountId, live);
}

async function scheduleReconnect(accountId: string, live: LiveEntry, reason: string) {
  if (live.stopped) return;
  live.attempts++;
  const delay = Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(live.attempts - 1, 10));
  await markDown(accountId);
  await setState(accountId, { qrState: "CONNECTING", qrCode: null, lastStatus: live.attempts >= 5 ? "ERROR" : "OK", lastMessage: `Reconectando (${reason}), tentativa ${live.attempts}…` });
  live.timer = setTimeout(() => void connectOnce(accountId, live), delay);
  await watchDown(accountId);
}

async function connectOnce(accountId: string, live: LiveEntry): Promise<void> {
  if (live.stopped) return;
  const acc = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { provider: true, enabled: true } });
  if (!acc || acc.provider !== "QR" || !acc.enabled) {
    liveSessions.delete(accountId);
    return;
  }
  try {
    // Número já pareado que ainda não voltou (inclusive após reiniciar o servidor): conta a queda até o "open".
    if (await dbKv(accountId).get("creds")) {
      await markDown(accountId);
      await watchDown(accountId);
    }
    await setState(accountId, { qrState: "CONNECTING" });
    // Lido antes de ligar o socket, para as mensagens desta conexão não mudarem a referência.
    live.since = await syncedUntil(accountId);
    const driver = await getQrDriver();
    const session = await driver.connect({ accountId, kv: dbKv(accountId), onEvent: (e) => void handleEvent(accountId, live, e).catch((err) => logger.error("whatsapp.qr_event_failed", { error: err instanceof Error ? err.message : String(err) })) });
    if (live.stopped) {
      session.close();
      return;
    }
    live.session = session;
  } catch (e) {
    logger.error("whatsapp.qr_connect_failed", { error: e instanceof Error ? e.message : String(e) });
    await scheduleReconnect(accountId, live, "falha ao conectar");
  }
}

/** Liga a sessão deste número NESTE processo. Sem credenciais salvas, gera um QR-Code para leitura. */
export async function startQrSession(accountId: string): Promise<void> {
  const cur = liveSessions.get(accountId);
  if (cur && !cur.stopped) return;
  const live: LiveEntry = { session: null, stopped: false, attempts: 0, timer: null, chain: Promise.resolve(), events: Promise.resolve(), history: Promise.resolve(), lastSendAt: 0, sentIds: new Set(), since: null, inflight: Promise.resolve(), syncTimer: null, media: Promise.resolve(), workTimer: null };
  liveSessions.set(accountId, live);
  await connectOnce(accountId, live);
}

export async function stopQrSession(accountId: string, opts: { logout: boolean }): Promise<void> {
  const live = liveSessions.get(accountId);
  if (live) {
    live.stopped = true;
    stopSyncMark(live);
    if (live.workTimer) clearInterval(live.workTimer);
    if (live.timer) clearTimeout(live.timer);
    if (opts.logout) await live.session?.logout().catch(() => undefined);
    live.session?.close();
    live.session = null;
    liveSessions.delete(accountId);
    await Promise.all([live.events, live.history]);
  }
  if (opts.logout) await dbKv(accountId).clear();
  // Desconexão pedida pela equipe não é queda.
  await clearDown(accountId);
  await setState(accountId, { qrState: "DISCONNECTED", qrCode: null });
}

/** Servidor subiu com o QR-Code desligado: nenhum número pode continuar aparecendo "Conectado". As credenciais ficam guardadas. */
export async function markQrSessionsOffline(): Promise<number> {
  const affected = await db.whatsappAccount.findMany({ where: { provider: "QR", qrState: { not: "DISCONNECTED" } }, select: { id: true } });
  for (const a of affected) await markDown(a.id);
  const r = await db.whatsappAccount.updateMany({
    where: { provider: "QR", qrState: { not: "DISCONNECTED" } },
    data: { qrState: "DISCONNECTED", qrCode: null, qrUpdatedAt: new Date(), lastStatus: "ERROR", lastMessage: "A conexão por QR-Code está desligada neste servidor. Nenhuma mensagem está sendo recebida." },
  });
  for (const a of affected) await watchDown(a.id, "off");
  return r.count;
}

/** Ao subir o servidor: religa as sessões que já tinham sido pareadas (as que nunca foram lidas não geram QR sozinhas). */
export async function resumeQrSessions(): Promise<number> {
  const rows = await db.whatsappAccount.findMany({ where: { provider: "QR", enabled: true, qrAuth: { some: { key: CRED } } }, select: { id: true } });
  let n = 0;
  for (const r of rows) {
    await startQrSession(r.id).catch((e) => logger.error("whatsapp.qr_resume_failed", { error: e instanceof Error ? e.message : String(e) }));
    n++;
    await new Promise((res) => setTimeout(res, 1500));
  }
  return n;
}

// ---------------- ações do escritório ----------------

export async function connectQr(ctx: TenantContext, input: { label: string; riskAck: boolean }) {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx, "integrations:manage");
  requireCertKey();
  await assertMfaEnabled(ctx.userId);
  if (input.riskAck !== true) throw new ValidationError("Confirme que entendeu os riscos.", { riskAck: ["É preciso confirmar que você entendeu os riscos desta conexão."] });
  const label = input.label.trim();
  if (!label || label.length > 80) throw new ValidationError("Informe um nome de até 80 caracteres.", { label: ["Nome obrigatório."] });
  const existing = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { id: true, provider: true } });
  if (existing) await stopQrSession(existing.id, { logout: false });
  const data = { label, provider: "QR", phoneNumberId: null, tokenEnc: null, wabaId: null, enabled: true, qrState: "CONNECTING", qrCode: null, riskAckAt: new Date(), riskAckById: ctx.userId, lastStatus: null, lastMessage: null };
  const acc = existing
    ? await db.whatsappAccount.update({ where: { id: existing.id }, data, select: { id: true } })
    : await db.whatsappAccount.create({ data: { ...data, organizationId: ctx.organizationId, createdById: ctx.userId }, select: { id: true } });
  await audit({ action: "whatsapp.qr_connect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_account", resourceId: acc.id, metadata: { previous: existing?.provider ?? null }, meta: ctx.meta });
  await startQrSession(acc.id);
  return { id: acc.id };
}

export type QrStatus = { state: string; qrDataUrl: string | null; phone: string | null; message: string | null; updatedAt: Date | null };

export async function getQrStatus(ctx: TenantContext): Promise<QrStatus> {
  assertCan(ctx, "whatsapp:manage");
  const a = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { provider: true, qrState: true, qrCode: true, qrPhone: true, lastMessage: true, qrUpdatedAt: true } });
  if (!a || a.provider !== "QR") throw new NotFoundError("A conexão por QR-Code não está configurada.");
  const qrDataUrl = a.qrState === "QR" && a.qrCode ? await QRCode.toDataURL(a.qrCode, { margin: 1, width: 280, errorCorrectionLevel: "M" }) : null;
  return { state: a.qrState, qrDataUrl, phone: a.qrPhone, message: a.lastMessage, updatedAt: a.qrUpdatedAt };
}

/** Sai da sessão (o aparelho perde o vínculo) e apaga as chaves. Conversas e mensagens ficam. Para voltar, é preciso ler um QR-Code novo. */
export async function disconnectQr(ctx: TenantContext) {
  assertCan(ctx, "whatsapp:manage");
  const a = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { id: true, provider: true } });
  if (!a || a.provider !== "QR") throw new NotFoundError("A conexão por QR-Code não está configurada.");
  await stopQrSession(a.id, { logout: true });
  await audit({ action: "whatsapp.qr_disconnect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "whatsapp_account", resourceId: a.id, meta: ctx.meta });
}

/** Gera um QR-Code novo (descarta a sessão anterior). */
export async function restartQr(ctx: TenantContext) {
  assertCan(ctx, "whatsapp:manage");
  assertCan(ctx,"integrations:manage");
  const a = await db.whatsappAccount.findFirst({ where: { organizationId: ctx.organizationId, isPrimary: true }, select: { id: true, provider: true, enabled: true } });
  if (!a || a.provider !== "QR") throw new NotFoundError("A conexão por QR-Code não está configurada.");
  if (!a.enabled) throw new ConflictError("O atendimento está desligado. Ligue-o antes de gerar o QR-Code.");
  await assertMfaEnabled(ctx.userId);
  await db.whatsappCampaign.updateMany({where:{accountId:a.id,organizationId:ctx.organizationId,status:{in:["APPROVED","SENDING"]}},data:{status:"PAUSED"}});
  await stopQrSession(a.id, { logout: true });
  await startQrSession(a.id);
  await audit({action:"whatsapp.qr_repair",organizationId:ctx.organizationId,userId:ctx.userId,resourceType:"whatsapp_account",resourceId:a.id,meta:ctx.meta});
}

/**
 * Pede ao celular conectado as mensagens anteriores à mais antiga desta conversa (até 50 por pedido).
 * Elas chegam alguns segundos depois pelo histórico, sem acionar atendimento nem automações.
 */
export async function requestOlderFromPhone(ctx: TenantContext, conversationId: string): Promise<void> {
  assertCan(ctx, "whatsapp:read");
  const conv = await db.whatsappConversation.findFirst({ where: { AND: [{ id: conversationId, organizationId: ctx.organizationId }, conversationVisibility(ctx)] }, select: { waId: true, accountId: true, account: { select: { provider: true } } } });
  if (!conv) throw new NotFoundError("Conversa não encontrada.");
  if (conv.account.provider !== "QR") throw new ValidationError("Só é possível buscar mensagens antigas no celular quando o número está conectado por QR-Code.");
  const prefix = `qr:${conv.accountId}:`;
  const oldest = await db.whatsappMessage.findFirst({
    where: { conversationId, organizationId: ctx.organizationId, waMessageId: { startsWith: prefix }, direction: { in: ["IN", "OUT"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { waMessageId: true, direction: true, createdAt: true },
  });
  if (!oldest?.waMessageId) throw new ValidationError("Esta conversa ainda não tem mensagens vindas do celular para servir de ponto de partida.");
  const live = liveSessions.get(conv.accountId);
  const session = live?.session;
  if (!session?.fetchOlder) throw new ConflictError("O WhatsApp não está conectado agora. Confira a conexão em Atendimento → Configurações.");
  const request: OlderRequest = { requestId: null, accountId: conv.accountId, chat: conv.waId, askedAt: Date.now(), oldest: oldest.createdAt, answered: false };
  olderRequests.set(conversationId, request);
  try {
    request.requestId = (await session.fetchOlder(conv.waId, { id: oldest.waMessageId.slice(prefix.length), fromMe: oldest.direction === "OUT", timestamp: oldest.createdAt }, 50)) || null;
  } catch (e) {
    olderRequests.delete(conversationId);
    throw e;
  }
}

/** Depois disto sem resposta, a tela avisa que o celular não respondeu. */
const olderTimeoutMs = () => Math.max(50, Number(process.env.WHATSAPP_QR_OLDER_TIMEOUT_MS ?? 60_000));
type OlderRequest = { requestId: string | null; accountId: string; chat: string; askedAt: number; oldest: Date; answered: boolean };
const gOlder = globalThis as unknown as { __waOlder?: Map<string, OlderRequest> };
const olderRequests = (gOlder.__waOlder ??= new Map<string, OlderRequest>());

function answerOlderRequest(accountId: string, requestId: string | null, chats: string[]) {
  const seen = new Set(chats.flatMap((c) => waIdVariants(c)));
  for (const r of olderRequests.values()) {
    if (r.accountId !== accountId) continue;
    if ((requestId && r.requestId === requestId) || seen.has(r.chat)) r.answered = true;
  }
}

export type OlderStatus = { state: "waiting" | "received" | "nothing" | "no_response"; count: number };

/** O que aconteceu com o último pedido desta conversa. */
export async function olderRequestStatus(ctx: TenantContext, conversationId: string): Promise<OlderStatus> {
  assertCan(ctx, "whatsapp:read");
  const conv = await db.whatsappConversation.findFirst({ where: { AND: [{ id: conversationId, organizationId: ctx.organizationId }, conversationVisibility(ctx)] }, select: { id: true } });
  if (!conv) throw new NotFoundError("Conversa não encontrada.");
  const request = olderRequests.get(conversationId);
  if (!request) return { state: "no_response", count: 0 };
  const count = await db.whatsappMessage.count({ where: { conversationId, organizationId: ctx.organizationId, createdAt: { lt: request.oldest } } });
  const late = Date.now() - request.askedAt >= olderTimeoutMs();
  if (request.answered) {
    const pending = await db.whatsappHistoryQueue.count({ where: { accountId: request.accountId, chat: { in: waIdVariants(request.chat) }, attempts: 0 } });
    if (pending && !late) return { state: "waiting", count };
    return { state: count ? "received" : "nothing", count };
  }
  if (!late) return { state: "waiting", count };
  return { state: count ? "received" : "no_response", count };
}
