import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { assertActiveMember } from "./case.service";

/** Colaborador precisa ser membro ativo do escritório e, em processo sigiloso, já ter acesso a ele. */
export async function assertCollaborator(ctx: TenantContext, caseId: string | null | undefined, userId: string) {
  await assertActiveMember(ctx, userId);
  if (!caseId) return;
  const kase = await db.case.findFirst({ where: { id: caseId, organizationId: ctx.organizationId }, select: { confidential: true, members: { where: { userId }, select: { id: true } } } });
  if (!kase?.confidential || kase.members.length) return;
  const m = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId, status: "ACTIVE" }, select: { role: { select: { permissions: true } } } });
  if (!m?.role.permissions.includes("organization:manage")) throw new ValidationError("A pessoa precisa ter acesso ao processo sigiloso antes de participar da atividade.");
}
