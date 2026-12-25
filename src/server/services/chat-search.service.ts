import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { safeChatPreview } from "@/lib/whatsapp/safe-preview";
import { assertCan, type TenantContext } from "@/server/context";
import { conversationVisibility, conversationVisibilitySql } from "./chat-visibility";

export const SEARCH_PAGE = 30;
export type MessageHit = {
  messageId: string; conversationId: string; direction: "IN" | "OUT"; createdAt: string;
  snippet: string; edited: boolean; deleted: boolean;
  contactName: string | null; clientName: string | null; waId: string; accountId: string;
};

function snippet(text: string, q: string): string {
  const flat = (safeChatPreview(text) ?? "").replace(/\s+/g, " ");
  const at = Math.max(0, flat.toLowerCase().indexOf(q.toLowerCase()) - 40);
  const chars = Array.from(flat.slice(at));
  return `${at > 0 ? "…" : ""}${chars.slice(0, 140).join("")}${chars.length > 140 ? "…" : ""}`;
}

/** Busca no texto das mensagens recebidas e enviadas, respeitando o escritório e o sigilo de processo. */
export async function searchMessages(ctx: TenantContext, input: { q: string; accountId?: string | null; before?: string | null }): Promise<{ items: MessageHit[]; nextCursor: string | null }> {
  assertCan(ctx, "whatsapp:read");
  const q = input.q.trim();
  if (q.length < 3 || q.length > 80) throw new ValidationError("Digite de 3 a 80 caracteres.", { q: ["Digite de 3 a 80 caracteres."] });
  const cursor = input.before
    ? await db.whatsappMessage.findFirst({ where: { id: input.before, organizationId: ctx.organizationId, conversation: conversationVisibility(ctx) }, select: { id: true, createdAt: true } })
    : null;
  if (input.before && !cursor) return { items: [], nextCursor: null };
  // Links de cadastro de autenticação não são pesquisáveis.
  const match = (column: Prisma.Sql) => Prisma.sql`strpos(lower(regexp_replace(${column}, 'otpauth(-migration)?://[^[:space:]]*', '', 'gi')), lower(${q})) > 0`;
  const rows = await db.$queryRaw<{ id: string; conversation_id: string; direction: "IN" | "OUT"; created_at: Date; body: string | null; edited_body: string | null; deleted_at: Date | null; wa_id: string; contact_name: string | null; client_name: string | null; account_id: string }[]>`
    SELECT m.id, m.conversation_id, m.direction, m.created_at, m.body, m.edited_body, m.deleted_at, c.wa_id, c.contact_name, cl.name AS client_name, c.account_id
    FROM whatsapp_messages m
    JOIN whatsapp_conversations c ON c.id = m.conversation_id AND c.organization_id = m.organization_id
    LEFT JOIN clients cl ON cl.id = c.client_id AND cl.organization_id = c.organization_id
    WHERE m.organization_id = ${ctx.organizationId}::uuid AND m.direction IN ('IN','OUT')
      AND (${match(Prisma.sql`m.body`)} OR ${match(Prisma.sql`m.edited_body`)})
      ${conversationVisibilitySql(ctx)}
      ${input.accountId ? Prisma.sql`AND c.account_id = ${input.accountId}::uuid` : Prisma.empty}
      ${cursor ? Prisma.sql`AND (m.created_at, m.id) < (${cursor.createdAt}, ${cursor.id}::uuid)` : Prisma.empty}
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ${SEARCH_PAGE + 1}`;
  const page = rows.slice(0, SEARCH_PAGE);
  return {
    items: page.map((r) => ({
      messageId: r.id, conversationId: r.conversation_id, direction: r.direction, createdAt: r.created_at.toISOString(),
      snippet: snippet(r.edited_body?.toLowerCase().includes(q.toLowerCase()) ? r.edited_body : (r.body ?? r.edited_body ?? ""), q),
      edited: r.edited_body !== null, deleted: r.deleted_at !== null,
      contactName: r.contact_name, clientName: r.client_name, waId: r.wa_id, accountId: r.account_id,
    })),
    nextCursor: rows.length > SEARCH_PAGE ? page.at(-1)!.id : null,
  };
}
