import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/permissions/check";
import { can, type TenantContext } from "@/server/context";

/**
 * Sigilo de processo no Chat: a conversa ligada (processo principal ou adicional) a um processo sigiloso só aparece
 * para a equipe do processo e para quem administra o escritório. Vale para TODA leitura de conversa e do que sai dela.
 */
export function conversationVisibility(ctx: TenantContext): Prisma.WhatsappConversationWhereInput {
  if (can(ctx, "organization:manage")) return {};
  const hidden: Prisma.CaseWhereInput = { confidential: true, members: { none: { userId: ctx.userId } } };
  return {
    AND: [
      { OR: [{ caseId: null }, { case: { is: { OR: [{ confidential: false }, { members: { some: { userId: ctx.userId } } }] } } }] },
      { caseLinks: { none: { case: hidden } } },
    ],
  };
}

/** Mesma regra para consultas em SQL; `c` é o apelido de `whatsapp_conversations`. */
export function conversationVisibilitySql(ctx: TenantContext): Prisma.Sql {
  if (can(ctx, "organization:manage")) return Prisma.empty;
  return Prisma.sql`AND NOT EXISTS (
    SELECT 1 FROM cases k
    WHERE k.confidential
      AND (k.id = c.case_id OR EXISTS (SELECT 1 FROM whatsapp_conversation_cases cc WHERE cc.conversation_id = c.id AND cc.case_id = k.id))
      AND NOT EXISTS (SELECT 1 FROM case_members cm WHERE cm.case_id = k.id AND cm.user_id = ${ctx.userId}::uuid)
  )`;
}

/** Recusa como "não encontrada", para não revelar que a conversa existe. */
export async function assertConversationVisible(ctx: TenantContext, conversationId: string): Promise<void> {
  const found = await db.whatsappConversation.findFirst({ where: { AND: [{ id: conversationId, organizationId: ctx.organizationId }, conversationVisibility(ctx)] }, select: { id: true } });
  if (!found) throw new NotFoundError("Conversa não encontrada.");
}

/** Processos sigilosos (principal ou adicionais) ligados à conversa. Com algum, texto e nome não saem dela por automação. */
export async function confidentialCasesOf(organizationId: string, conversationId: string): Promise<{ id: string; deletedAt: Date | null }[]> {
  return db.case.findMany({
    where: { organizationId, confidential: true, OR: [{ whatsappConversations: { some: { id: conversationId } } }, { whatsappConversationLinks: { some: { conversationId } } }] },
    select: { id: true, deletedAt: true },
    orderBy: { createdAt: "asc" },
  });
}

/** Dentre estes usuários, quem pode ver a conversa (para avisos e distribuição, que não têm um contexto de sessão). */
export async function usersWithConversationAccess(organizationId: string, conversationId: string, userIds: string[]): Promise<string[]> {
  if (!userIds.length) return [];
  const confidential = await db.case.findMany({
    where: { organizationId, confidential: true, OR: [{ whatsappConversations: { some: { id: conversationId } } }, { whatsappConversationLinks: { some: { conversationId } } }] },
    select: { members: { select: { userId: true } } },
  });
  if (!confidential.length) return userIds;
  const admins = new Set((await db.membership.findMany({ where: { organizationId, userId: { in: userIds }, role: { permissions: { has: "organization:manage" } } }, select: { userId: true } })).map((m) => m.userId));
  return userIds.filter((id) => admins.has(id) || confidential.every((c) => c.members.some((m) => m.userId === id)));
}
