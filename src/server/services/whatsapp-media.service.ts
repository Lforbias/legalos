import { randomUUID } from "node:crypto";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { deleteObject, putObject } from "@/lib/storage/local-storage";
import { liveSessions } from "@/lib/whatsapp/qr/live";
import { assertCan, type TenantContext } from "@/server/context";
import { conversationVisibility } from "./chat-visibility";
import { memoryDownloads, openText } from "./whatsapp-history-queue";

/** Arquivos que faltam: baixados à parte das mensagens, com prazo, e tentados de novo. */
const MAX_ATTEMPTS = 6;
const PARALLEL = 3;
export const mediaTimeoutMs = () => Math.max(50, Number(process.env.WHATSAPP_MEDIA_TIMEOUT_MS ?? 60_000));

export function withTimeout<T>(work: Promise<T>, ms = mediaTimeoutMs()): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("O download do arquivo passou do prazo.")), ms)))]).finally(() => clearTimeout(timer));
}

type Pending = { id: string; organizationId: string; waMessageId: string | null; mediaRef: string | null; mediaMime: string | null; mediaAttempts: number };
const select = { id: true, organizationId: true, waMessageId: true, mediaRef: true, mediaMime: true, mediaAttempts: true } as const;

async function downloadOne(accountId: string, m: Pending): Promise<boolean> {
  let key: string | null = null;
  try {
    const memory = memoryDownloads.get(m.waMessageId ?? "");
    const session = liveSessions.get(accountId)?.session;
    const ref = m.mediaRef ? openText(m.mediaRef) : "";
    const work = memory ? memory() : ref && session?.downloadMedia ? session.downloadMedia(ref) : null;
    if (!work) throw new Error("Não há como baixar este arquivo agora.");
    const buffer = await withTimeout(work);
    key = `${m.organizationId}/${randomUUID()}`;
    await putObject(key, buffer);
    const saved = await db.whatsappMessage.updateMany({ where: { id: m.id, mediaKey: null }, data: { mediaKey: key, mediaSize: buffer.length, mediaMime: m.mediaMime ?? "application/octet-stream", mediaRef: null, mediaNextAt: null, error: null } });
    if (!saved.count) await deleteObject(key);
    memoryDownloads.delete(m.waMessageId ?? "");
    return true;
  } catch (e) {
    if (key) await deleteObject(key).catch(() => undefined);
    logger.warn("whatsapp.media_failed", { messageId: m.id, error: e instanceof Error ? e.message : String(e) });
    await db.whatsappMessage.updateMany({ where: { id: m.id, mediaKey: null }, data: { mediaAttempts: { increment: 1 }, mediaNextAt: new Date(Date.now() + Math.min(6 * 3_600_000, 60_000 * 4 ** m.mediaAttempts)) } });
    return false;
  }
}

/** Baixa o que está vencido neste número, do mais novo para o mais antigo. Sem conexão, não gasta tentativas. */
export async function fetchPendingMedia(accountId: string): Promise<void> {
  for (;;) {
    const live = liveSessions.get(accountId);
    if (!live?.session || live.stopped) return;
    const rows = await db.whatsappMessage.findMany({
      where: { conversation: { accountId }, mediaRef: { not: null }, mediaKey: null, mediaAttempts: { lt: MAX_ATTEMPTS }, OR: [{ mediaNextAt: null }, { mediaNextAt: { lte: new Date() } }] },
      orderBy: { createdAt: "desc" },
      take: PARALLEL,
      select,
    });
    if (!rows.length) return;
    await Promise.all(rows.map((r) => downloadOne(accountId, r)));
  }
}

/** A equipe pediu para tentar de novo (vale mesmo depois de esgotadas as tentativas automáticas). */
export async function retryMedia(ctx: TenantContext, messageId: string): Promise<void> {
  assertCan(ctx, "whatsapp:read");
  const m = await db.whatsappMessage.findFirst({ where: { id: messageId, organizationId: ctx.organizationId, mediaKey: null, mediaRef: { not: null }, conversation: conversationVisibility(ctx) }, select: { ...select, conversation: { select: { accountId: true } } } });
  if (!m) throw new NotFoundError("Arquivo não encontrado.");
  if (!liveSessions.get(m.conversation.accountId)?.session) throw new ConflictError("O WhatsApp não está conectado agora.");
  if (!(await downloadOne(m.conversation.accountId, { ...m, mediaAttempts: 0 }))) throw new ConflictError("Ainda não foi possível baixar. Confira se o celular está ligado e com internet.");
}
