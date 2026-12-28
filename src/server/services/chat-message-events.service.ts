import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { DELETED_PREVIEW } from "@/lib/whatsapp/message-text";
import { waIdVariants } from "@/lib/whatsapp/phone";
import { previewLine, safeChatPreview } from "@/lib/whatsapp/safe-preview";

/**
 * Reação, edição e exclusão RECEBIDAS (QR-Code e Meta). Só altera mensagem que já existe: não cria conversa,
 * não conta como não lida, não dispara robô nem envia nada. O texto original é preservado.
 */
export type MessageEvent = {
  kind: "reaction" | "edit" | "delete";
  /** `wa_message_id` da mensagem atingida (com o prefixo do QR quando for o caso). */
  target: string;
  /** Emoji (vazio/nulo = reação retirada) ou o texto novo. */
  value: string | null;
  at: Date;
  /** Feito pelo próprio escritório (no celular). */
  fromMe: boolean;
  waId: string;
};
type Account = { id: string; organizationId: string };
export type Reactions = { contact?: { emoji: string; at: string }; team?: { emoji: string; at: string } };

/** O aviso pode chegar antes da mensagem (sincronização fora de ordem): espera alguns minutos, em memória. */
const EARLY_TTL_MS = 10 * 60_000;
const early = new Map<string, { at: number; list: MessageEvent[] }>();

export async function applyMessageEvent(account: Account, e: MessageEvent): Promise<void> {
  const found = await db.whatsappMessage.findFirst({
    where: { waMessageId: e.target, organizationId: account.organizationId, conversation: { accountId: account.id } },
    select: { id: true, conversationId: true, direction: true, conversation: { select: { waId: true } } },
  });
  if (!found) return hold(account.id, e);
  // Só o contato da própria conversa; edição e exclusão só valem para o que o mesmo lado escreveu.
  if (!waIdVariants(e.waId).includes(found.conversation.waId)) return;
  if (found.direction !== "IN" && found.direction !== "OUT") return;
  if (e.kind !== "reaction" && found.direction !== (e.fromMe ? "OUT" : "IN")) return;

  const changed = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM whatsapp_messages WHERE id = ${found.id}::uuid FOR UPDATE`;
    const m = await tx.whatsappMessage.findUniqueOrThrow({ where: { id: found.id }, select: { body: true, editedBody: true, editedAt: true, deletedAt: true, reactions: true } });
    if (e.kind === "delete") {
      if (m.deletedAt) return false;
      await tx.whatsappMessage.update({ where: { id: found.id }, data: { deletedAt: e.at } });
      return true;
    }
    if (e.kind === "edit") {
      const text = e.value?.slice(0, 4096);
      if (!text || m.deletedAt || (m.editedAt && e.at < m.editedAt) || text === (m.editedBody ?? m.body)) return false;
      await tx.whatsappMessage.update({ where: { id: found.id }, data: { editedBody: text, editedAt: e.at } });
      return true;
    }
    const side = e.fromMe ? "team" : "contact";
    const reactions: Reactions = { ...((m.reactions as Reactions | null) ?? {}) };
    const current = reactions[side];
    if (current && new Date(current.at) > e.at) return false;
    // A retirada também guarda a hora, para um reenvio atrasado não devolver a reação.
    reactions[side] = { emoji: (e.value ?? "").slice(0, 16), at: e.at.toISOString() };
    await tx.whatsappMessage.update({ where: { id: found.id }, data: { reactions: reactions as unknown as Prisma.InputJsonValue } });
    return false;
  });
  if (changed) await refreshPreview(found.conversationId, found.id);
}

/** Edição ou exclusão da última mensagem aparece na lista. */
async function refreshPreview(conversationId: string, messageId: string) {
  const last = await db.whatsappMessage.findFirst({ where: { conversationId, direction: { in: ["IN", "OUT"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, editedBody: true, deletedAt: true } });
  if (last?.id !== messageId) return;
  const text = last.deletedAt ? DELETED_PREVIEW : safeChatPreview(last.editedBody);
  if (text) await db.whatsappConversation.update({ where: { id: conversationId }, data: { lastPreview: previewLine(text) } });
}

function hold(accountId: string, e: MessageEvent) {
  const key = `${accountId}:${e.target}`;
  for (const [k, v] of early) {
    if (early.size < 1000 && Date.now() - v.at < EARLY_TTL_MS) break;
    early.delete(k);
  }
  const entry = early.get(key) ?? { at: Date.now(), list: [] };
  if (entry.list.length < 20) entry.list.push(e);
  early.set(key, entry);
}

/** Chamado logo depois de gravar uma mensagem. */
export async function applyEarlyEvents(account: Account, waMessageId: string): Promise<void> {
  const key = `${account.id}:${waMessageId}`;
  const entry = early.get(key);
  if (!entry) return;
  early.delete(key);
  for (const e of entry.list) await applyMessageEvent(account, e);
}
