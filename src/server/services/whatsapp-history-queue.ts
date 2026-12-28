import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { openBytes, sealBytes } from "@/lib/security/pfx";
import type { QrInbound } from "@/lib/whatsapp/qr/types";
import { requireCertKey } from "./whatsapp-auth";
import { qrMessageId } from "./whatsapp-transport";

/**
 * Fila GRAVADA do histórico que o celular entrega. A biblioteca considera o lote entregue assim que o emite, e o
 * WhatsApp não reenvia: primeiro grava tudo aqui, depois processa. O que sobra é retomado após reinício.
 */
const MAX_ATTEMPTS = 8;
const CHUNK = 500;

/** Baixadores que só existem na memória (mensagem sem `ref`). Somem num reinício. */
const g = globalThis as unknown as { __waDownloads?: Map<string, () => Promise<Buffer>> };
export const memoryDownloads = (g.__waDownloads ??= new Map<string, () => Promise<Buffer>>());

export const sealText = (v: string) => sealBytes(Buffer.from(v, "utf8"), requireCertKey());
export const openText = (v: string) => openBytes(v, requireCertKey()).toString("utf8");

export async function enqueueHistory(accountId: string, messages: QrInbound[], contacts: { chat: string; name: string }[], missed: (m: QrInbound) => boolean): Promise<void> {
  const account = await db.whatsappAccount.findUnique({ where: { id: accountId }, select: { organizationId: true } });
  if (!account) return;
  const names = new Map(contacts.map((c) => [c.chat, c.name]));
  for (let i = 0; i < messages.length; i += CHUNK) {
    await db.whatsappHistoryQueue.createMany({
      data: messages.slice(i, i + CHUNK).map((m) => {
        const { media, timestamp, ...rest } = m;
        if (media && !media.ref) memoryDownloads.set(qrMessageId(accountId, m.id), media.download);
        const stored = { ...rest, name: names.get(m.chat) ?? m.name, timestamp: timestamp.toISOString(), media: media ? { kind: media.kind, mime: media.mime, filename: media.filename, ref: media.ref } : null };
        return { accountId, waMessageId: qrMessageId(accountId, m.id), organizationId: account.organizationId, chat: m.chat, missed: missed(m), sentAt: timestamp, payloadEnc: sealText(JSON.stringify(stored)) };
      }),
      skipDuplicates: true,
    });
  }
}

/**
 * Processa o que está vencido, do mais antigo para o mais novo. `handle` que falha fica para depois (até `MAX_ATTEMPTS`);
 * o que esgotar continua gravado, para diagnóstico.
 */
export async function drainHistory(accountId: string, missed: boolean, stopped: () => boolean, handle: (m: QrInbound) => Promise<unknown>): Promise<void> {
  for (;;) {
    if (stopped()) return;
    const rows = await db.whatsappHistoryQueue.findMany({ where: { accountId, missed, attempts: { lt: MAX_ATTEMPTS }, nextAt: { lte: new Date() } }, orderBy: [{ sentAt: "asc" }, { waMessageId: "asc" }], take: 100 });
    if (!rows.length) return;
    for (const row of rows) {
      if (stopped()) return;
      const where = { accountId_waMessageId: { accountId, waMessageId: row.waMessageId } };
      try {
        const data = JSON.parse(openText(row.payloadEnc)) as Omit<QrInbound, "timestamp" | "media"> & { timestamp: string; media: Omit<NonNullable<QrInbound["media"]>, "download"> | null };
        const download = memoryDownloads.get(row.waMessageId) ?? (async () => { throw new Error("Arquivo ainda não baixado."); });
        await handle({ ...data, timestamp: new Date(data.timestamp), media: data.media ? { ...data.media, download } : null });
        await db.whatsappHistoryQueue.deleteMany({ where: { accountId, waMessageId: row.waMessageId } });
      } catch (e) {
        logger.error("whatsapp.qr_history_message_failed", { accountId, error: e instanceof Error ? e.message : String(e) });
        await db.whatsappHistoryQueue.update({ where, data: { attempts: { increment: 1 }, nextAt: new Date(Date.now() + 60_000 * 2 ** row.attempts) } });
      }
    }
  }
}
