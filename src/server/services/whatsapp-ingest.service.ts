import { withTimeout } from "./whatsapp-media.service";
import { applyEarlyEvents } from "./chat-message-events.service";
import { Prisma } from "@prisma/client";
import { FAILED_PREFIX, previewLine, safeChatPreview } from "@/lib/whatsapp/safe-preview";
import { chatContactBlocked } from "./chat-contact-control.service";
import { emitChatEvent } from "./chat-workbench.service";
import { applyInboundLifecycle, humanReplyLifecycle } from "./chat-lifecycle.service";
import { randomUUID } from "node:crypto";
import { recordSurveyAnswer } from "@/server/services/chat-extras.service";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { deleteObject, putObject } from "@/lib/storage/local-storage";
import { WhatsappApiError } from "@/lib/whatsapp/client";
import { AWAY_COOLDOWN_MS, TYPE_LABEL } from "@/lib/whatsapp/constants";
import { isOutsideHours } from "@/lib/whatsapp/hours";
import { phoneCandidates, waIdVariants } from "@/lib/whatsapp/phone";
import { runInboundAutomations } from "./chat-automation.service";
import { runInboundDialogs } from "./chat-dialogs.service";
import { runBot } from "./chat-bot.service";
import { handleBillingReply } from "./chat-billing.service";
import { autoAssign } from "./chat-queue.service";
import { handleAntiFraud } from "./antifraud.service";
import { isUniqueViolation } from "./db-errors";
import { getTransport } from "./whatsapp-transport";

export type IngestAccount = { id: string; organizationId: string; awayEnabled: boolean; awayMessage: string | null; openFrom: string; openUntil: string; openDays: number[] };
export type IngestMessage = {
  /** Já com o prefixo do meio (QR) quando for o caso: é o que vai para `wa_message_id`. */
  waMessageId: string;
  referral?: {source:string;adId:string;campaign:string};
  /** `wa_message_id` da mensagem citada. */
  replyTo?: string | null;
  waId: string;
  contactName: string | null;
  type: string;
  text: string | null;
  timestamp: Date;
  /** Mensagem enviada pelo próprio aparelho (só existe na conexão por QR-Code). */
  fromMe: boolean;
  /** Mensagem atrasada (ex.: chegou com a sessão caída): conta como não lida, mas não dispara resposta automática. */
  noAutoReply?: boolean;
  /** Recuperada do histórico depois de uma queda: não é anunciada a integrações como mensagem recém-chegada. */
  recovered?: boolean;
  media: { mime: string | null; filename: string | null; /** Dados cifrados para baixar depois. */ ref?: string | null; fetch: () => Promise<{ buffer: Buffer; mime: string }> } | null;
};

async function matchClient(organizationId: string, waId: string, client: Pick<Prisma.TransactionClient, "$queryRaw"> = db): Promise<string | null> {
  if (waId.startsWith("lid:") || waId.startsWith("bsuid:")) return null;
  const cands = phoneCandidates(waId);
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT id FROM clients
     WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
       AND regexp_replace(coalesce(phone, ''), '\\D', '', 'g') = ANY(${cands}::text[])
     LIMIT 2`;
  return rows.length === 1 ? (rows[0]?.id ?? null) : null; // ambiguidade (mesmo telefone em 2 clientes): não vincula sozinho
}

/**
 * Conversa deste contato, casando com e sem o nono dígito. A de número idêntico tem preferência; entre variantes, a mais recente.
 * Conversas duplicadas que já existam NÃO são unificadas.
 */
export async function findContactConversation(accountId: string, waId: string, client: Pick<Prisma.TransactionClient, "whatsappConversation"> = db) {
  const rows = await client.whatsappConversation.findMany({
    where: { accountId, waId: { in: waIdVariants(waId) } },
    orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
    select: { id: true, waId: true, status: true, clientId: true, contactName: true },
  });
  return rows.find((r) => r.waId === waId) ?? rows[0] ?? null;
}

/**
 * Mídia que o cliente mandou é sempre guardada, mesmo com o teste do escritório vencido: não é a equipe aumentando
 * o uso, e uma foto ou áudio perdido aqui não volta (o WhatsApp não reenvia). A cota do plano vale para o que a equipe envia.
 */
async function storeMedia(organizationId: string, media: IngestMessage["media"] | undefined) {
  if (!media) return null;
  try {
    const f = await withTimeout(media.fetch());
    const key = `${organizationId}/${randomUUID()}`;
    await putObject(key, f.buffer);
    return { key, mime: (media.mime ?? f.mime).slice(0, 100), size: f.buffer.length };
  } catch (e) {
    logger.warn("whatsapp.media_failed", { error: e instanceof Error ? e.message : String(e) });
    return { error: e instanceof WhatsappApiError ? e.message : "A mídia não pôde ser baixada." };
  }
}

/**
 * Garante a conversa de um contato importado (sem mensagem): criada em Encerradas, com o cliente casado pelo telefone.
 * Devolve o id e se foi criada agora. Nunca altera uma conversa existente além de preencher o nome vazio.
 */
export async function ensureHistoricalConversation(account: Pick<IngestAccount, "id" | "organizationId">, c: { waId: string; contactName: string | null; createdAt: Date | null }): Promise<{ id: string; created: boolean }> {
  const key = { accountId: account.id, waId: c.waId };
  const found = await findContactConversation(account.id, c.waId);
  if (found) {
    if (!found.contactName && c.contactName) await db.whatsappConversation.update({ where: { id: found.id }, data: { contactName: c.contactName } });
    return { id: found.id, created: false };
  }
  const at = c.createdAt && !Number.isNaN(c.createdAt.getTime()) ? c.createdAt : new Date();
  const clientId = await matchClient(account.organizationId, c.waId);
  const r = await db.whatsappConversation.createMany({
    data: { ...key, organizationId: account.organizationId, clientId, contactName: c.contactName, status: "CLOSED", serviceStatus: "CLOSED", createdAt: at, closedAt: at },
    skipDuplicates: true,
  });
  const conv = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: key }, select: { id: true } });
  return { id: conv.id, created: r.count > 0 };
}

const isNotForChat = async (waMessageId: string) => Boolean(await db.whatsappOffchatSend.findUnique({ where: { waMessageId }, select: { waMessageId: true } }));

/** Eco de um envio do sistema que não pertence ao Chat (código de assinatura, aviso ao advogado, assistente). */
export async function isOffChatEcho(waMessageId: string): Promise<boolean> {
  if (await isNotForChat(waMessageId)) return true;
  const notice = await import("./notice-whatsapp.service");
  if (await notice.isNoticeAskEcho(waMessageId)) return true;
  const agent = await import("./whatsapp-agent.service");
  return agent.isAgentEcho(waMessageId);
}

/** Opções da importação de histórico por planilha: autor da equipe, mensagem automática (robô) e anotação interna. */
export type HistoricalExtra = { authorId?: string | null; automatic?: boolean; note?: boolean };

/** Folga entre a hora da planilha e a do celular para a mesma mensagem. */
export const SAME_MESSAGE_MS = 90_000;

/** A mensagem já veio pela planilha: passa a ter o identificador do WhatsApp (reação, edição e arquivo acham por ele). */
async function adoptImported(tx: Prisma.TransactionClient, accountId: string, m: Omit<IngestMessage, "media" | "referral"> & { media?: IngestMessage["media"] }): Promise<boolean> {
  if (!m.waMessageId.startsWith("qr:") || (!m.text && !m.media)) return false;
  const found = await tx.whatsappMessage.findMany({
    where: {
      conversation: { accountId, waId: { in: waIdVariants(m.waId) } },
      waMessageId: { startsWith: "csv:" },
      direction: m.fromMe ? "OUT" : "IN",
      createdAt: { gte: new Date(m.timestamp.getTime() - SAME_MESSAGE_MS), lte: new Date(m.timestamp.getTime() + SAME_MESSAGE_MS) },
      ...(m.text ? { body: m.text } : { type: m.type, mediaKey: null }),
    },
    select: { id: true, createdAt: true },
  });
  const best = found.sort((a, b) => Math.abs(a.createdAt.getTime() - m.timestamp.getTime()) - Math.abs(b.createdAt.getTime() - m.timestamp.getTime()))[0];
  if (!best) return false;
  await tx.whatsappMessage.update({ where: { id: best.id }, data: { waMessageId: m.waMessageId, replyToWaId: m.replyTo ?? null, mediaMime: m.media?.mime ?? undefined, mediaName: m.media?.filename ?? undefined, mediaRef: m.media?.ref ?? null } });
  return true;
}

/** A mensagem chegou de novo e o arquivo dela ainda falta: guarda os dados novos de download e zera as tentativas. */
async function refreshMediaRef(m: Pick<IngestMessage, "waMessageId"> & { media?: IngestMessage["media"] }) {
  if (!m.media?.ref) return;
  await db.whatsappMessage.updateMany({ where: { waMessageId: m.waMessageId, mediaKey: null }, data: { mediaRef: m.media.ref, mediaAttempts: 0, mediaNextAt: null } });
}

/** Registra a cópia histórica sem mexer em atendimento, contadores ou automações. */
export async function ingestHistoricalMessage(account: Pick<IngestAccount, "id" | "organizationId">, m: Omit<IngestMessage, "media" | "referral"> & { media?: IngestMessage["media"] }, extra: HistoricalExtra = {}): Promise<boolean> {
  if (Number.isNaN(m.timestamp.getTime())) return false;
  const { organizationId } = account;
  const key = { accountId: account.id, waId: m.waId };
  const label = TYPE_LABEL[m.type] ?? "Mensagem";
  if (await db.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true } })) {
    await refreshMediaRef(m);
    return false;
  }
  if (!extra.note && (await (m.fromMe ? isOffChatEcho(m.waMessageId) : isNotForChat(m.waMessageId)))) return false;
  // Mídia antiga: baixada fora da transação (pode demorar); se o WhatsApp não a tiver mais, fica só o rótulo.
  const media = m.media && !m.media.ref ? await storeMedia(organizationId, m.media) : null;
  const stored = media && "key" in media ? media : null;
  const body = m.text ?? (stored || m.media?.ref ? null : m.type === "text" ? null : `[${label}]`);
  const preview = previewLine(safeChatPreview(body) ?? `[${label}]`);

  const saved = await db.$transaction(async (tx) => {
    const duplicate = await tx.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true } });
    if (duplicate) return false;
    if (!extra.note && (await adoptImported(tx, account.id, m))) return false;

    let conversation: { id: string } | null = await findContactConversation(account.id, m.waId, tx);
    if (!conversation) {
      const clientId = await matchClient(organizationId, m.waId, tx);
      await tx.whatsappConversation.createMany({
        data: { ...key, organizationId, clientId, contactName: m.contactName, status: "CLOSED", serviceStatus: "CLOSED", createdAt: m.timestamp, closedAt: m.timestamp },
        skipDuplicates: true,
      });
      conversation = await tx.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: key }, select: { id: true } });
    }

    const result = await tx.whatsappMessage.createMany({
      data: {
        organizationId, conversationId: conversation.id, waMessageId: m.waMessageId, historical: true,
        direction: extra.note ? "NOTE" : m.fromMe ? "OUT" : "IN", status: extra.note ? "NOTE" : m.fromMe ? "SENT" : "RECEIVED",
        type: m.type, body, createdAt: m.timestamp, replyToWaId: m.replyTo ?? null, authorId: extra.authorId ?? null, automatic: extra.automatic ?? false,
        mediaKey: stored?.key ?? null, mediaMime: stored?.mime ?? m.media?.mime ?? null, mediaName: m.media?.filename ?? null, mediaSize: stored?.size ?? null,
        mediaRef: stored ? null : (m.media?.ref ?? null),
      },
      skipDuplicates: true,
    });
    if (result.count && !extra.note) {
      await tx.whatsappConversation.updateMany({
        where: { id: conversation.id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: m.timestamp } }] },
        data: { lastMessageAt: m.timestamp, lastPreview: preview },
      });
    }
    return result.count > 0;
  });
  if (!saved && stored?.key) await deleteObject(stored.key).catch(() => undefined);
  if (saved) await applyEarlyEvents(account, m.waMessageId);
  return saved;
}

const CLAIM_MS = 2 * 60_000;
/** O que já foi feito depois de gravar a mensagem, para o reenvio não repetir. */
type Pending = { created: boolean; reopened: boolean; late?: boolean; reassign?: boolean; counted?: boolean; announced?: boolean; bot?: boolean };

/** Grava uma mensagem recebida (ou enviada pelo próprio aparelho) uma única vez. */
export async function ingestMessage(account: IngestAccount, m: IngestMessage): Promise<void> {
  const dup = await db.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true, organizationId: true, conversationId: true, ingestPending: true } });
  if (dup) {
    // Reenvio da Meta, eco do próprio envio ou histórico repetido. Só volta a processar o que ficou pela metade.
    if (!dup.ingestPending || dup.organizationId !== account.organizationId) return;
    const claim = await db.whatsappMessage.updateMany({ where: { id: dup.id, OR: [{ ingestClaimedAt: null }, { ingestClaimedAt: { lt: new Date(Date.now() - CLAIM_MS) } }] }, data: { ingestClaimedAt: new Date() } });
    // Ainda em andamento: devolve erro para a Meta reenviar mais tarde (se o outro processo morreu, o reenvio retoma).
    if (claim.count !== 1) throw new Error("Mensagem ainda em processamento.");
    await finishIngest(account, m, dup.conversationId, dup.id, dup.ingestPending as Pending);
    return;
  }

  // Envios do sistema que voltam como eco não viram conversa (se a consulta falhar, o erro sobe: melhor repetir do que expor um código).
  if (m.fromMe && (await isOffChatEcho(m.waMessageId))) return;
  // Publicações pelo WhatsApp: a resposta "OK <código>" não vira conversa no Chat.
  {
    const nw = await import("./notice-whatsapp.service");
    if (!m.fromMe && m.text) {
      // Resposta já tratada que volta pela sincronização: não pode valer para outro pedido.
      if (await isNotForChat(m.waMessageId)) return;
      if (await nw.handleNoticeReply(account.organizationId, account.id, m.waId, m.text, new Date(), m.timestamp, m.noAutoReply).catch((e) => { logger.warn("notice_whatsapp.reply_error", { error: e instanceof Error ? e.message : String(e) }); return false; })) {
        await db.whatsappOffchatSend.createMany({ data: { waMessageId: m.waMessageId, organizationId: account.organizationId }, skipDuplicates: true });
        return;
      }
    }
  }
  // Assistente do LegalOS: mensagem de alguém da equipe (celular cadastrado, recurso ligado) vai para o assistente, não para o Chat.
  {
    const agent = await import("./whatsapp-agent.service");
    if (await agent.routeToAgent(account, m).catch((e) => { logger.warn("whatsapp_agent.route_error", { error: e instanceof Error ? e.message : String(e) }); return false; })) return;
  }

  const sel = { id: true, status: true } as const;
  let created = false;
  let conv: { id: string; status: string; clientId: string | null } | null = await findContactConversation(account.id, m.waId);
  if (!conv) {
    const clientId = await matchClient(account.organizationId, m.waId);
    try {
      conv = await db.whatsappConversation.create({ data: { organizationId: account.organizationId, accountId: account.id, waId: m.waId, contactName: m.fromMe ? null : m.contactName, clientId }, select: { ...sel, clientId: true } });
      created = true;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      conv = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: account.id, waId: m.waId } }, select: { ...sel, clientId: true } });
    }
  } else if (!conv.clientId) {
    const clientId = await matchClient(account.organizationId, m.waId);
    if (clientId) await db.whatsappConversation.update({ where: { id: conv.id }, data: { clientId } });
  }

  // Recuperada depois de uma queda: o arquivo é baixado à parte, para não segurar a fila.
  const later = Boolean(m.recovered && m.media?.ref);
  const media = later ? null : await storeMedia(account.organizationId, m.media);
  const stored = media && "key" in media ? media : null;
  const mediaError = media && "error" in media ? media.error : null;
  const label = TYPE_LABEL[m.type] ?? "Mensagem";
  const body = m.text ?? (m.media ? null : m.type === "text" ? null : `[${label}]`);
  const pending: Pending = { created, reopened: !created && conv.status === "CLOSED" };
  let messageId: string;
  try {
    ({ id: messageId } = await db.whatsappMessage.create({
      data: {
        organizationId: account.organizationId, conversationId: conv.id, direction: m.fromMe ? "OUT" : "IN", waMessageId: m.waMessageId, type: m.type, body,
        mediaKey: stored?.key ?? null, mediaMime: stored?.mime ?? m.media?.mime ?? null, mediaName: m.media?.filename ?? null, mediaSize: stored?.size ?? null,
        mediaRef: stored ? null : (m.media?.ref ?? null),
        status: m.fromMe ? "SENT" : "RECEIVED", error: mediaError, createdAt: m.timestamp, replyToWaId: m.replyTo ?? null,
        ingestPending: pending, ingestClaimedAt: new Date(),
      },
      select: { id: true },
    }));
  } catch (e) {
    if (stored?.key) await deleteObject(stored.key);
    if (isUniqueViolation(e)) return;
    throw e;
  }
  // Hora em que ESTE sistema recebeu (serve para perceber que um número parou de receber).
  if (!m.fromMe) await db.whatsappAccount.updateMany({ where: { id: account.id }, data: { lastReceivedAt: new Date() } });
  await finishIngest(account, m, conv.id, messageId, pending);
  await applyEarlyEvents(account, m.waMessageId);
}

const RESUME_WINDOW_MS = 7 * 86_400_000;

/**
 * Retoma mensagens gravadas cujos efeitos ficaram pela metade. A Meta reenvia; a conexão por QR-Code não,
 * então sem isto a conversa ficaria sem não lida, fila e responsável. Só toca no que não está reservado.
 */
export async function resumePendingIngests(now = new Date(), organizationId?: string): Promise<{ resumed: number; failed: number }> {
  const stale = { OR: [{ ingestClaimedAt: null }, { ingestClaimedAt: { lt: new Date(now.getTime() - CLAIM_MS) } }] };
  const rows = await db.whatsappMessage.findMany({
    where: { ...(organizationId ? { organizationId } : {}), ingestPending: { not: Prisma.DbNull }, createdAt: { gte: new Date(now.getTime() - RESUME_WINDOW_MS) }, ...stale },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, organizationId: true, conversationId: true, waMessageId: true, type: true, body: true, direction: true, mediaKey: true, mediaMime: true, createdAt: true, conversation: { select: { waId: true, contactName: true, accountId: true } } },
  });
  const out = { resumed: 0, failed: 0 };
  // mais antigas primeiro
  for (const r of rows.reverse()) {
    const account = await db.whatsappAccount.findFirst({ where: { id: r.conversation.accountId, organizationId: r.organizationId, enabled: true }, select: { id: true, organizationId: true, awayEnabled: true, awayMessage: true, openFrom: true, openUntil: true, openDays: true } });
    if (!account) continue;
    const claim = await db.whatsappMessage.updateMany({ where: { id: r.id, ingestPending: { not: Prisma.DbNull }, ...stale }, data: { ingestClaimedAt: new Date() } });
    if (claim.count !== 1) continue;
    const state = (await db.whatsappMessage.findUniqueOrThrow({ where: { id: r.id }, select: { ingestPending: true } })).ingestPending as Pending;
    const hasMedia = Boolean(r.mediaKey || r.mediaMime);
    const m: IngestMessage = {
      waMessageId: r.waMessageId!, waId: r.conversation.waId, contactName: r.conversation.contactName, type: r.type,
      text: r.body === `[${TYPE_LABEL[r.type] ?? "Mensagem"}]` ? null : r.body, timestamp: r.createdAt, fromMe: r.direction === "OUT",
      noAutoReply: now.getTime() - r.createdAt.getTime() > CLAIM_MS * 3,
      // a mídia já foi guardada; aqui só indica que havia uma
      media: hasMedia ? { mime: r.mediaMime, filename: null, fetch: async () => { throw new Error("Mídia já guardada."); } } : null,
    };
    try {
      await finishIngest(account, m, r.conversationId, r.id, state);
      out.resumed++;
    } catch (e) {
      out.failed++;
      logger.warn("whatsapp.resume_failed", { messageId: r.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** Aplica os efeitos da mensagem gravada. Se falhar, solta a reserva para o reenvio retomar de onde parou. */
async function finishIngest(account: IngestAccount, m: IngestMessage, conversationId: string, messageId: string, state: Pending) {
  try {
    await applyIngestEffects(account, m, conversationId, messageId, state);
    await db.whatsappMessage.update({ where: { id: messageId }, data: { ingestPending: Prisma.DbNull, ingestClaimedAt: null } });
  } catch (e) {
    await db.whatsappMessage.update({ where: { id: messageId }, data: { ingestClaimedAt: null } }).catch(() => undefined);
    throw e;
  }
}

/** Bloqueio conferido ANTES de contar e reabrir. */
async function mutedBeforeCount(organizationId: string, accountId: string, waId: string) {
  const rows = await db.$queryRaw<{ blocked: boolean }[]>`SELECT blocked FROM chat_contact_controls WHERE organization_id=${organizationId}::uuid AND account_id=${accountId}::uuid AND wa_id=${waId}`;
  return rows[0]?.blocked ?? false;
}

async function applyIngestEffects(account: IngestAccount, m: IngestMessage, conversationId: string, messageId: string, state: Pending) {
  const conv = await db.whatsappConversation.findUniqueOrThrow({ where: { id: conversationId }, select: { id: true, waId: true, lastAwayAt: true, assignedToId: true, lastMessageAt: true, botPaused: true } });
  const label = TYPE_LABEL[m.type] ?? "Mensagem";
  const body = m.text ?? (m.media ? null : m.type === "text" ? null : `[${label}]`);
  const preview = previewLine(safeChatPreview(body) ?? `[${label}]`);
  const save = (patch: Partial<Pending>) => db.whatsappMessage.update({ where: { id: messageId }, data: { ingestPending: Object.assign(state, patch) } });
  if (m.fromMe) {
    // Quem respondeu pelo celular já leu o que o cliente mandou até ali.
    await db.whatsappConversation.updateMany({ where: { id: conv.id, unreadCount: { gt: 0 }, OR: [{ lastInboundAt: null }, { lastInboundAt: { lte: m.timestamp } }] }, data: { unreadCount: 0 } });
    if (conv.lastMessageAt && m.timestamp < conv.lastMessageAt) return;
    await humanReplyLifecycle(account.organizationId, conv.id);
    await db.whatsappConversation.update({ where: { id: conv.id }, data: { lastMessageAt: m.timestamp, lastPreview: preview } });
    return;
  }
  const { created } = state;
  // Só avança prévia e horários: uma mensagem atrasada não passa na frente do que já é mais novo.
  const newer = { id: conv.id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: m.timestamp } }] };
  // Contato bloqueado: a mensagem fica guardada, sem reabrir, contar como não lida, distribuir ou responder.
  if (!state.announced && !state.counted && (await mutedBeforeCount(account.organizationId, account.id, conv.waId))) {
    await handleBillingReply(account.organizationId, conv.id, conv.waId, m.text, true); // "PARAR" continua valendo, sem resposta
    await db.whatsappConversation.updateMany({ where: newer, data: { lastMessageAt: m.timestamp, lastPreview: preview } });
    return;
  }
  if (!state.counted) {
    // Cobrança: "PARAR" em resposta a um lembrete só registra a saída da lista; não reabre nem aciona robô/automações.
    if (!created) {
      await db.whatsappConversation.updateMany({ where: { id: conv.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: m.timestamp } }] }, data: { lastInboundAt: m.timestamp } }); // abre a janela de 24 h para a confirmação
      if (await handleBillingReply(account.organizationId, conv.id, conv.waId, m.text, m.noAutoReply)) {
        await db.whatsappConversation.updateMany({ where: newer, data: { lastMessageAt: m.timestamp, lastPreview: preview } });
        return;
      }
    }
    const transition = await applyInboundLifecycle(account.organizationId, conv.id, m.timestamp);
    if (transition.stale) return;
    // A não lida e a marca de "já contada" entram juntas, para o reenvio não somar de novo.
    await db.$transaction([
      db.whatsappConversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 }, ...(m.contactName && !transition.late ? { contactName: m.contactName } : {}) } }),
      db.whatsappConversation.updateMany({ where: { id: conv.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: m.timestamp } }] }, data: { lastInboundAt: m.timestamp } }),
      db.whatsappConversation.updateMany({ where: newer, data: { lastMessageAt: m.timestamp, lastPreview: preview } }),
      save({ counted: true, reassign: transition.reassign, late: transition.late }),
    ]);
  }
  // Fora de ordem: conta como não lida, mas robô, automações e ausência não respondem a ela.
  if (state.late) m = { ...m, noAutoReply: true };
  if (!state.announced) {
    if(m.referral)await db.$executeRaw`INSERT INTO chat_contact_events(id,organization_id,conversation_id,kind,payload) VALUES(${randomUUID()}::uuid,${account.organizationId}::uuid,${conv.id}::uuid,'ATTRIBUTION',${JSON.stringify(m.referral)}::jsonb)`;
    if(!m.recovered)await emitChatEvent(account.organizationId,"chat.message.received",{conversationId:conv.id,providerMessageId:m.waMessageId,type:m.type}).catch(()=>0);
    await save({ announced: true });
  }
  if(await chatContactBlocked(account.organizationId,account.id,conv.waId))return; // bloqueado enquanto era processada
  // Pesquisa de satisfação: resposta só com nota (0 a 10) fica registrada e não aciona robô nem automações.
  if (!created && (await recordSurveyAnswer(account.organizationId, conv.id, m.text).catch(() => false))) return;
  // LegalOS Chat: conversa nova, reaberta ou sem responsável entra na fila e é distribuída.
  const distributing = (await db.whatsappAccount.findUnique({ where: { id: account.id }, select: { autoAssignEnabled: true } }))?.autoAssignEnabled ?? true;
  if (distributing && (created || state.reassign || !conv.assignedToId)) await autoAssign(account.organizationId, conv.id).catch((e) => logger.warn("whatsapp.auto_assign_failed", { error: e instanceof Error ? e.message : String(e) }));
  // Selo antigolpe: se o sistema respondeu à conferência, robô, diálogos e ausência não falam por cima.
  if (!m.noAutoReply && (await handleAntiFraud(account.organizationId, conv.id, messageId, m.text))) return;
  const now = new Date();
  if (!m.noAutoReply) await runInboundAutomations(account, conv.id, { created, text: m.text, messageKey: m.waMessageId, now });
  // Sem texto, os diálogos só entregam a conversa ao responsável (não respondem ao cliente).
  await runInboundDialogs(account, conv.id, { text: m.noAutoReply ? null : m.text, messageKey: m.waMessageId, now });
  // O robô não é idempotente por mensagem: marca antes, para nunca avançar a triagem duas vezes.
  if (!state.bot && !m.noAutoReply) {
    await save({ bot: true });
    await runBot(account.organizationId, conv.id, { created, reopened: state.reopened, text: m.text, now });
  }
  if (!conv.botPaused && !m.noAutoReply) await maybeAway(account, conv.id, conv.lastAwayAt, m.waId, now); // "Chatbot: Não" cala também a ausência
}

/** Mensagem de ausência: fora do expediente, no máximo uma vez a cada 12 horas por conversa. Falha de envio não afeta o recebimento. */
async function maybeAway(account: IngestAccount, conversationId: string, lastAwayAt: Date | null, waId: string, now: Date) {
  if (!account.awayEnabled || !account.awayMessage) return;
  const org = await db.organization.findUnique({ where: { id: account.organizationId }, select: { timezone: true } });
  if (!org || !isOutsideHours(now, org.timezone, account.openFrom, account.openUntil, account.openDays)) return;
  if (lastAwayAt && now.getTime() - lastAwayAt.getTime() < AWAY_COOLDOWN_MS) return;
  // Reserva o envio antes (condicional), para duas mensagens simultâneas não gerarem duas respostas.
  const claimed = await db.whatsappConversation.updateMany({ where: { id: conversationId, OR: [{ lastAwayAt: null }, { lastAwayAt: { lt: new Date(now.getTime() - AWAY_COOLDOWN_MS) } }] }, data: { lastAwayAt: now } });
  if (claimed.count !== 1) return;
  try {
    const t = await getTransport(account.organizationId, account.id);
    const id = await t.sendText(waId, account.awayMessage);
    await db.whatsappMessage.create({ data: { organizationId: account.organizationId, conversationId, direction: "OUT", type: "text", body: account.awayMessage, status: "SENT", waMessageId: id, automatic: true } });
  } catch (e) {
    logger.warn("whatsapp.away_failed", { error: e instanceof Error ? e.message : String(e) });
  }
}

const RANK = { SENT: 1, DELIVERED: 2, READ: 3 } as const;

type Status = "sent" | "delivered" | "read" | "failed";
/** O aviso de entrega pode chegar antes de o envio ser gravado: espera alguns minutos, em memória, deste processo. */
const EARLY_TTL_MS = 10 * 60_000;
const early = new Map<string, { at: number; list: { status: Status; error: string | null }[] }>();
function holdStatus(organizationId: string, waMessageId: string, status: Status, error: string | null) {
  const key = `${organizationId}:${waMessageId}`;
  for (const [k, v] of early) {
    if (early.size < 1000 && Date.now() - v.at < EARLY_TTL_MS) break;
    early.delete(k);
  }
  const entry = early.get(key) ?? { at: Date.now(), list: [] };
  entry.list.push({ status, error });
  early.set(key, entry);
}
/** Chamado logo depois de gravar uma mensagem enviada. */
export async function applyEarlyStatus(organizationId: string, waMessageId: string | null | undefined): Promise<void> {
  const key = `${organizationId}:${waMessageId}`;
  const entry = early.get(key);
  if (!waMessageId || !entry) return;
  early.delete(key);
  for (const s of entry.list) await applyStatusUpdate(organizationId, waMessageId, s.status, s.error);
}

/** Aviso de entrega: só avança (enviada → entregue → lida); falha sempre registra o motivo. Ignora mensagens de outro escritório ou desconhecidas. */
export async function applyStatusUpdate(organizationId: string, waMessageId: string, status: "sent" | "delivered" | "read" | "failed", error: string | null): Promise<void> {
  const m = await db.whatsappMessage.findFirst({ where: { waMessageId, organizationId }, select: { id: true, status: true, conversationId:true } });
  if (!m) return holdStatus(organizationId, waMessageId, status, error);
  const next = status.toUpperCase();
  // A late sent/delivered/failed event cannot undo a read receipt.
  const eligible=status==="failed"?["PENDING","SENT"]:Object.keys(RANK).filter(k=>RANK[k as keyof typeof RANK]<RANK[next as keyof typeof RANK]).concat(["PENDING","FAILED"]);
  const changed=await db.whatsappMessage.updateMany({where:{id:m.id,organizationId,status:{in:eligible}},data:{status:next,error:status==="failed"?error??"O WhatsApp informou falha na entrega.":null}});
  if(changed.count&&(next==="FAILED"||m.status==="FAILED"))await markPreview(m.conversationId,m.id,next==="FAILED");
  if(changed.count)await emitChatEvent(organizationId,"chat.message.status",{conversationId:m.conversationId,messageId:m.id,status:next}).catch(()=>0);
}

/** Falha (ou entrega depois da falha) informada mais tarde: a prévia da lista só muda se for a última mensagem da conversa. */
async function markPreview(conversationId: string, messageId: string, failed: boolean) {
  const last = await db.whatsappMessage.findFirst({ where: { conversationId, direction: { in: ["IN", "OUT"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  if (last?.id !== messageId) return;
  const c = await db.whatsappConversation.findUnique({ where: { id: conversationId }, select: { lastPreview: true } });
  if (!c?.lastPreview) return;
  const plain = c.lastPreview.startsWith(FAILED_PREFIX) ? c.lastPreview.slice(FAILED_PREFIX.length) : c.lastPreview;
  await db.whatsappConversation.update({ where: { id: conversationId }, data: { lastPreview: failed ? `${FAILED_PREFIX}${plain}` : plain } });
}
