import { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { searchKey } from "@/lib/text/search-key";
import { can, type TenantContext } from "@/server/context";
import { caseVisibility } from "@/server/services/case.service";

const ACCENTED = "áàâãäéèêëíìîïóòôõöúùûüçñ";
const PLAIN = "aaaaaeeeeiiiiooooouuuucn";

/** Ids cujo texto contém o termo, ignorando acentos. Só escolhe candidatos: permissão e sigilo ficam com quem chama. */
async function candidates(table: "clients" | "cases", column: "name" | "title", organizationId: string, q: string) {
  const pattern = `%${searchKey(q).replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM ${Prisma.raw(table)}
    WHERE organization_id = ${organizationId}::uuid AND deleted_at IS NULL
      AND translate(lower(${Prisma.raw(column)}), ${ACCENTED}, ${PLAIN}) LIKE ${pattern}
    ORDER BY updated_at DESC LIMIT 200`;
  return rows.map((r) => r.id);
}

export async function searchClientsIgnoringAccents(ctx: TenantContext, q: string, take = 5) {
  if (!can(ctx, "clients:read")) return [];
  const ids = await candidates("clients", "name", ctx.organizationId, q);
  if (!ids.length) return [];
  return db.client.findMany({
    where: { id: { in: ids }, organizationId: ctx.organizationId, deletedAt: null },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take,
    select: { id: true, name: true, document: true, type: true, phone: true },
  });
}

export async function searchCasesIgnoringAccents(ctx: TenantContext, q: string, take = 5) {
  if (!can(ctx, "cases:read")) return [];
  const ids = await candidates("cases", "title", ctx.organizationId, q);
  if (!ids.length) return [];
  return db.case.findMany({
    where: { AND: [{ id: { in: ids }, organizationId: ctx.organizationId, deletedAt: null, archivedAt: null }, caseVisibility(ctx)] },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take,
    select: { id: true, title: true, number: true },
  });
}
