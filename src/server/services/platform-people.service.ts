/** Admin do SaaS: trocar o responsável de um escritório e ver/encerrar os aparelhos conectados de um usuário. */
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export async function officeMembers(pc: PlatformCtx, orgId: string) {
  await assertPlatform(pc);
  const rows = await db.membership.findMany({
    where: { organizationId: orgId, status: "ACTIVE", user: { disabledAt: null }, role: { key: { not: "CLIENT" } } },
    select: { userId: true, user: { select: { name: true, email: true } }, role: { select: { key: true, name: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role.name, owner: m.role.key === "OWNER" }));
}

/** O novo vira dono; quem era dono passa a gerente (continua no escritório). */
export async function changeOfficeOwner(pc: PlatformCtx, orgId: string, userId: string) {
  await assertPlatform(pc);
  await db.$transaction(async (tx) => {
    const member = await tx.membership.findFirst({ where: { organizationId: orgId, userId, status: "ACTIVE", user: { disabledAt: null }, role: { key: { not: "CLIENT" } }, organization: { deletedAt: null } }, select: { id: true, role: { select: { key: true } } } });
    if (!member) throw new NotFoundError("Essa pessoa não é da equipe ativa do escritório.");
    if (member.role.key === "OWNER") throw new ConflictError("Essa pessoa já é responsável.");
    const roles = await tx.role.findMany({ where: { organizationId: orgId, key: { in: ["OWNER", "ADMIN"] } }, select: { id: true, key: true } });
    const owner = roles.find((r) => r.key === "OWNER");
    const admin = roles.find((r) => r.key === "ADMIN");
    if (!owner || !admin) throw new ConflictError("O escritório não tem os papéis padrão.");
    await tx.membership.updateMany({ where: { organizationId: orgId, roleId: owner.id }, data: { roleId: admin.id } });
    await tx.membership.update({ where: { id: member.id }, data: { roleId: owner.id } });
    await audit({ action: "platform.org_owner_change", organizationId: orgId, userId: pc.userId, resourceType: "user", resourceId: userId, meta: pc.meta }, tx);
  });
}

export async function userDevices(pc: PlatformCtx, userId: string) {
  await assertPlatform(pc);
  return db.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, userAgent: true, ipAddress: true, lastSeenAt: true, createdAt: true },
    orderBy: { lastSeenAt: "desc" }, take: 30,
  });
}

/** Sem `sessionId`, encerra todos os aparelhos. */
export async function endDevices(pc: PlatformCtx, userId: string, sessionId?: string) {
  await assertPlatform(pc);
  const target = await db.user.findUnique({ where: { id: userId }, select: { platformAdmin: { select: { userId: true } } } });
  if (!target) throw new NotFoundError("Usuário não encontrado.");
  if (target.platformAdmin) throw new ConflictError("Super-administradores só são alterados pelo script de administração.");
  const r = await db.session.updateMany({ where: { userId, revokedAt: null, ...(sessionId ? { id: sessionId } : {}) }, data: { revokedAt: new Date() } });
  await audit({ action: "platform.user_sessions_end", userId: pc.userId, resourceType: "user", resourceId: userId, metadata: { count: r.count }, meta: pc.meta });
  return r.count;
}
