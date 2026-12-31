/** Contas de teste: o que fica fora dos números do admin da plataforma. */
import { db } from "@/lib/db/client";

/**
 * `orgIds`: escritórios marcados como teste. `userIds`: pessoas que só participam de escritórios de teste
 * (quem também está num escritório de verdade continua contando).
 */
export async function testScope(): Promise<{ orgIds: string[]; userIds: string[] }> {
  const orgIds = (await db.organization.findMany({ where: { isTestAccount: true }, select: { id: true } })).map((o) => o.id);
  if (!orgIds.length) return { orgIds, userIds: [] };
  const users = await db.user.findMany({
    where: { AND: [{ memberships: { some: { organizationId: { in: orgIds } } } }, { memberships: { every: { organizationId: { in: orgIds } } } }] },
    select: { id: true },
  });
  return { orgIds, userIds: users.map((u) => u.id) };
}
