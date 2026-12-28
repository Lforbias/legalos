import { z } from "zod";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility } from "./case.service";
import { listActiveMembers, userNames } from "./members";
import { notify } from "./notification.service";

/** Recados na ficha do cliente. Ler exige `clients:read`; anotar, `clients:write` ou `whatsapp:write` (quem atende). */
export const memoSchema = z.object({
  body: z.string().trim().min(2, "Escreva o recado.").max(1000, "Máximo de 1000 caracteres."),
  recipientId: z.uuid("Escolha para quem é o recado."),
});

export const canWriteMemo = (ctx: TenantContext) => can(ctx, "clients:read") && (can(ctx, "clients:write") || can(ctx, "whatsapp:write"));

async function findClient(ctx: TenantContext, clientId: string) {
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  return client;
}

export async function listClientMemos(ctx: TenantContext, clientId: string, take = 20) {
  assertCan(ctx, "clients:read");
  await findClient(ctx, clientId);
  const rows = await db.clientMemo.findMany({ where: { organizationId: ctx.organizationId, clientId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take });
  const names = await userNames(ctx, rows.flatMap((r) => [r.authorId, r.recipientId]));
  return rows.map((r) => ({ id: r.id, body: r.body, createdAt: r.createdAt, author: r.authorId ? (names.get(r.authorId) ?? null) : null, recipient: r.recipientId ? (names.get(r.recipientId) ?? null) : null }));
}

/** Quem pode receber e quem vem marcado: o responsável pelo processo mais recente do cliente que quem anota enxerga. */
export async function memoRecipients(ctx: TenantContext, clientId: string) {
  assertCan(ctx, "clients:read");
  const [members, latest] = await Promise.all([
    listActiveMembers(ctx),
    can(ctx, "cases:read")
      ? db.case.findFirst({
          where: { AND: [{ organizationId: ctx.organizationId, deletedAt: null, status: "ACTIVE", parties: { some: { clientId } }, members: { some: { role: "RESPONSIBLE" } } }, caseVisibility(ctx)] },
          orderBy: { createdAt: "desc" },
          select: { members: { where: { role: "RESPONSIBLE" }, select: { userId: true }, take: 1 } },
        })
      : null,
  ]);
  const responsible = latest?.members[0]?.userId;
  return { members: members.map((m) => ({ id: m.id, name: m.name })), suggested: members.some((m) => m.id === responsible) ? responsible! : "" };
}

export async function addClientMemo(ctx: TenantContext, clientId: string, raw: unknown) {
  assertCan(ctx, "clients:read");
  if (!canWriteMemo(ctx)) assertCan(ctx, "clients:write");
  const v = memoSchema.parse(raw);
  const client = await findClient(ctx, clientId);
  const member = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: v.recipientId, status: "ACTIVE" }, select: { userId: true } });
  if (!member) throw new ValidationError("Escolha alguém da equipe para receber o recado.", { recipientId: ["Escolha alguém da equipe."] });
  const memo = await db.clientMemo.create({ data: { organizationId: ctx.organizationId, clientId, authorId: ctx.userId, recipientId: v.recipientId, body: v.body } });
  if (v.recipientId !== ctx.userId) {
    await notify({ organizationId: ctx.organizationId, userId: v.recipientId, kind: "client.memo", title: `Recado de ${client.name}`, body: v.body, link: `/clientes/${clientId}`, dedupeKey: `memo:${memo.id}` });
  }
  await audit({ action: "client.memo_add", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client", resourceId: clientId, metadata: { memoId: memo.id }, meta: ctx.meta });
  return memo;
}
