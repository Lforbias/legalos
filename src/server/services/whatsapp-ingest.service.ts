import type { Prisma } from "@prisma/client";
import { previewLine, safeChatPreview } from "@/lib/whatsapp/safe-preview";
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
import { phoneCandidates } from "@/lib/whatsapp/phone";
import { runInboundAutomations } from "./chat-automation.service";
import { runInboundDialogs } from "./chat-dialogs.service";
import { runBot } from "./chat-bot.service";
import { handleBillingReply } from "./chat-billing.service";
import { autoAssign } from "./chat-queue.service";
import { isUniqueViolation } from "./db-errors";
import { getTransport } from "./whatsapp-transport";

export type IngestAccount = { id: string; organizationId: string; awayEnabled: boolean; awayMessage: string | null; openFrom: string; openUntil: string; openDays: number[] };
export type IngestMessage = {
  /** Já com o prefixo do meio (QR) quando for o caso: é o que vai para `wa_message_id`. */
  waMessageId: string;
  referral?: {source:string;adId:string;campaign:string};
  waId: string;
  contactName: string | null;
  type: string;
  text: string | null;
  timestamp: Date;
  /** Mensagem enviada pelo próprio aparelho (só existe na conexão por QR-Code). */
  fromMe: boolean;
  media: { mime: string | null; filename: string | null; fetch: () => Promise<{ buffer: Buffer; mime: string }> } | null;
};

async function matchClient(organizationId: string, waId: string, client: Pick<Prisma.TransactionClient, "$queryRaw"> = db): Promise<string | null> {
  if (waId.startsWith("lid:")) return null;
  const cands = phoneCandidates(waId);
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT id FROM clients
     WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
       AND regexp_replace(coalesce(phone, ''), '\\D', '', 'g') = ANY(${cands}::text[])
     LIMIT 2`;
  return rows.length === 1 ? (rows[0]?.id ?? null) : null; // ambiguidade (mesmo telefone em 2 clientes): não vincula sozinho
}

/**
 * Mídia que o cliente mandou é sempre guardada, mesmo com o teste do escritório vencido: não é a equipe aumentando
 * o uso, e uma foto ou áudio perdido aqui não volta (o WhatsApp não reenvia). A cota do plano vale para o que a equipe envia.
 */
async function storeMedia(organizationId: string, media: IngestMessage["media"] | undefined) {
  if (!media) return null;
  try {
    const f = await media.fetch();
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
  const found = await db.whatsappConversation.findUnique({ where: { accountId_waId: key }, select: { id: true, contactName: true } });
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

/** Opções da importação de histórico por planilha: autor da equipe, mensagem automática (robô) e anotação interna. */
export type HistoricalExtra = { authorId?: string | null; automatic?: boolean; note?: boolean };

/** Registra a cópia histórica sem mexer em atendimento, contadores ou automações. */
export async function ingestHistoricalMessage(account: Pick<IngestAccount, "id" | "organizationId">, m: Omit<IngestMessage, "media" | "referral"> & { media?: IngestMessage["media"] }, extra: HistoricalExtra = {}): Promise<boolean> {
  if (Number.isNaN(m.timestamp.getTime())) return false;
  const { organizationId } = account;
  const key = { accountId: account.id, waId: m.waId };
  const label = TYPE_LABEL[m.type] ?? "Mensagem";
  if (await db.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true } })) return false;
  // Mídia antiga: baixada fora da transação (pode demorar); se o WhatsApp não a tiver mais, fica só o rótulo.
  const media = m.media ? await storeMedia(organizationId, m.media) : null;
  const stored = media && "key" in media ? media : null;
  const body = m.text ?? (stored ? null : m.type === "text" ? null : `[${label}]`);
  const preview = previewLine(safeChatPreview(body) ?? `[${label}]`);

  const saved = await db.$transaction(async (tx) => {
    const duplicate = await tx.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true } });
    if (duplicate) return false;

    let conversation = await tx.whatsappConversation.findUnique({ where: { accountId_waId: key }, select: { id: true } });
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
        type: m.type, body, createdAt: m.timestamp, authorId: extra.authorId ?? null, automatic: extra.automatic ?? false,
        mediaKey: stored?.key ?? null, mediaMime: stored?.mime ?? m.media?.mime ?? null, mediaName: m.media?.filename ?? null, mediaSize: stored?.size ?? null,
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
  return saved;
}

/** Grava uma mensagem recebida (ou enviada pelo próprio aparelho) uma única vez. */
export async function ingestMessage(account: IngestAccount, m: IngestMessage): Promise<void> {
  const dup = await db.whatsappMessage.findFirst({ where: { waMessageId: m.waMessageId }, select: { id: true } });
  if (dup) return; // reenvio da Meta, eco do próprio envio, ou histórico repetido

  // Publicações pelo WhatsApp: o eco do aviso enviado ao advogado e a resposta "OK <código>" não viram conversa no Chat.
  {
    const nw = await import("./notice-whatsapp.service");
    if (m.fromMe && (await nw.isNoticeAskEcho(m.waMessageId).catch(() => false))) return;
    if (!m.fromMe && m.text && (await nw.handleNoticeReply(account.organizationId, account.id, m.waId, m.text).catch((e) => { logger.warn("notice_whatsapp.reply_error", { error: e instanceof Error ? e.message : String(e) }); return false; }))) return;
  }
  // Assistente do LegalOS: mensagem de alguém da equipe (celular cadastrado, recurso ligado) vai para o assistente, não para o Chat.
  {
    const agent = await import("./whatsapp-agent.service");
    if (await agent.routeToAgent(account, m).catch((e) => { logger.warn("whatsapp_agent.route_error", { error: e instanceof Error ? e.message : String(e) }); return false; })) return;
  }

  const sel = { id: true, clientId: true, lastAwayAt: true, status: true, assignedToId: true, lastMessageAt:true, botPaused: true } as const;
  let created = false;
  let conv = await db.whatsappConversation.findUnique({ where: { accountId_waId: { accountId: account.id, waId: m.waId } }, select: sel });
  if (!conv) {
    const clientId = await matchClient(account.organizationId, m.waId);
    try {
      conv = await db.whatsappConversation.create({ data: { organizationId: account.organizationId, accountId: account.id, waId: m.waId, contactName: m.fromMe ? null : m.contactName, clientId }, select: sel });
      created = true;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      conv = await db.whatsappConversation.findUniqueOrThrow({ where: { accountId_waId: { accountId: account.id, waId: m.waId } }, select: sel });
    }
  } else if (!conv.clientId) {
    const clientId = await matchClient(account.organizationId, m.waId);
    if (clientId) await db.whatsappConversation.update({ where: { id: conv.id }, data: { clientId } });
  }

  const media = await storeMedia(account.organizationId, m.media);
  const stored = media && "key" in media ? media : null;
  const mediaError = media && "error" in media ? media.error : null;
  const label = TYPE_LABEL[m.type] ?? "Mensagem";
  const body = m.text ?? (m.media ? null : m.type === "text" ? null : `[${label}]`);
  try {
    await db.whatsappMessage.create({
      data: {
        organizationId: account.organizationId, conversationId: conv.id, direction: m.fromMe ? "OUT" : "IN", waMessageId: m.waMessageId, type: m.type, body,
        mediaKey: stored?.key ?? null, mediaMime: stored?.mime ?? m.media?.mime ?? null, mediaName: m.media?.filename ?? null, mediaSize: stored?.size ?? null,
        status: m.fromMe ? "SENT" : "RECEIVED", error: mediaError, createdAt: m.timestamp,
      },
    });
  } catch (e) {
    if (stored?.key) await deleteObject(stored.key);
    if (isUniqueViolation(e)) return;
    throw e;
  }
  const preview = previewLine(safeChatPreview(body) ?? `[${label}]`);
  if (m.fromMe) {
    if(conv.lastMessageAt&&m.timestamp<conv.lastMessageAt)return;
    await humanReplyLifecycle(account.organizationId,conv.id);
    await db.whatsappConversation.update({ where: { id: conv.id }, data: { lastMessageAt: m.timestamp, lastPreview: preview } });
    return;
  }
  // Cobrança: "PARAR" em resposta a um lembrete só registra a saída da lista; não reabre nem aciona robô/automações.
  if (!created) {
    await db.whatsappConversation.update({ where: { id: conv.id }, data: { lastInboundAt: m.timestamp } }); // abre a janela de 24 h para a confirmação
    if (await handleBillingReply(account.organizationId, conv.id, m.waId, m.text)) {
      await db.whatsappConversation.update({ where: { id: conv.id }, data: { lastMessageAt: m.timestamp, lastPreview: preview } });
      return;
    }
  }
  const transition=await applyInboundLifecycle(account.organizationId,conv.id,m.timestamp);
  if(transition.stale)return;
  await db.whatsappConversation.update({
    where: { id: conv.id },
    data: { unreadCount: { increment: 1 }, lastInboundAt: m.timestamp, lastMessageAt: m.timestamp, lastPreview: preview, ...(m.contactName ? { contactName: m.contactName } : {}) },
  });
  if(m.referral)await db.$executeRaw`INSERT INTO chat_contact_events(id,organization_id,conversation_id,kind,payload) VALUES(${randomUUID()}::uuid,${account.organizationId}::uuid,${conv.id}::uuid,'ATTRIBUTION',${JSON.stringify(m.referral)}::jsonb)`;
  await emitChatEvent(account.organizationId,"chat.message.received",{conversationId:conv.id,providerMessageId:m.waMessageId,type:m.type}).catch(()=>0);
  if(await chatContactBlocked(account.organizationId,account.id,m.waId))return;
  // Pesquisa de satisfação: resposta só com nota (0 a 10) fica registrada e não aciona robô nem automações.
  if (!created && (await recordSurveyAnswer(account.organizationId, conv.id, m.text).catch(() => false))) return;
  // LegalOS Chat: conversa nova, reaberta ou sem responsável entra na fila e é distribuída.
  const distributing = (await db.whatsappAccount.findUnique({ where: { id: account.id }, select: { autoAssignEnabled: true } }))?.autoAssignEnabled ?? true;
  if (distributing && (created || transition.reassign || !conv.assignedToId)) await autoAssign(account.organizationId, conv.id).catch((e) => logger.warn("whatsapp.auto_assign_failed", { error: e instanceof Error ? e.message : String(e) }));
  const now = new Date();
  await runInboundAutomations(account, conv.id, { created, text: m.text, messageKey: m.waMessageId, now });
  await runInboundDialogs(account, conv.id, { text: m.text, messageKey: m.waMessageId, now });
  await runBot(account.organizationId, conv.id, { created, reopened: !created && conv.status === "CLOSED", text: m.text, now });
  if (!conv.botPaused) await maybeAway(account, conv.id, conv.lastAwayAt, m.waId, now); // "Chatbot: Não" cala também a ausência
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

/** Aviso de entrega: só avança (enviada → entregue → lida); falha sempre registra o motivo. Ignora mensagens de outro escritório ou desconhecidas. */
export async function applyStatusUpdate(organizationId: string, waMessageId: string, status: "sent" | "delivered" | "read" | "failed", error: string | null): Promise<void> {
  const m = await db.whatsappMessage.findFirst({ where: { waMessageId, organizationId }, select: { id: true, status: true, conversationId:true } });
  if (!m) return;
  const next = status.toUpperCase();
  // A late sent/delivered/failed event cannot undo a read receipt.
  const eligible=status==="failed"?["PENDING","SENT"]:Object.keys(RANK).filter(k=>RANK[k as keyof typeof RANK]<RANK[next as keyof typeof RANK]).concat(["PENDING","FAILED"]);
  const changed=await db.whatsappMessage.updateMany({where:{id:m.id,organizationId,status:{in:eligible}},data:{status:next,error:status==="failed"?error??"O WhatsApp informou falha na entrega.":null}});
  if(changed.count)await emitChatEvent(organizationId,"chat.message.status",{conversationId:m.conversationId,messageId:m.id,status:next}).catch(()=>0);
}
