import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible, caseVisibility, logCaseEvent } from "./case.service";
import { audit } from "./audit.service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";

/**
 * Caixa única da Central Judicial: publicações do DJEN público, intimações lidas pelo robô nos painéis do PJe e do eproc e as
 * trazidas do Astrea na importação (antes ficavam invisíveis porque o importador não marcava a origem).
 */
const PUBLIC_NOTICE_FILTER: Prisma.CourtNoticeWhereInput = {
  source: "IMPORTED",
  OR: [{ sourceSystem: "djen", originKind: "DJEN_PUBLICATION" }, { sourceSystem: { in: ["pje", "eproc"] }, originKind: "PRIVATE_COMMUNICATION" }, { sourceSystem: "astrea" }],
};
const PUBLIC_DJEN_NOTICE = { AND: [PUBLIC_NOTICE_FILTER] } satisfies Prisma.CourtNoticeWhereInput;

/** Publicações do DJEN, sem abrir permissões nem rotas da antiga caixa do BOX. */
export type CentralFilter = { source?: "tribunais" | "djen"; pendingOnly?: boolean };
const SOURCE_FILTER: Record<NonNullable<CentralFilter["source"]>, Prisma.CourtNoticeWhereInput> = {
  tribunais: { sourceSystem: { in: ["pje", "eproc"] }, originKind: "PRIVATE_COMMUNICATION" },
  djen: { sourceSystem: "djen", originKind: "DJEN_PUBLICATION" },
};
const PENDING: Prisma.CourtNoticeWhereInput = { status: { notIn: ["PROCESSED", "DISCARDED"] } };

/** Contagens dos filtros da Central (pendentes no total e por fonte). */
export async function countCentralNotices(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  const base = (extra: Prisma.CourtNoticeWhereInput): Prisma.CourtNoticeWhereInput => ({ organizationId: ctx.organizationId, deletedAt: null, AND: [PUBLIC_NOTICE_FILTER, extra], OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] });
  const [pending, tribunais, djen] = await Promise.all([db.courtNotice.count({ where: base(PENDING) }), db.courtNotice.count({ where: base({ AND: [PENDING, SOURCE_FILTER.tribunais] }) }), db.courtNotice.count({ where: base({ AND: [PENDING, SOURCE_FILTER.djen] }) })]);
  return { pending, tribunais, djen };
}

export async function listPublicDjenNotices(ctx: TenantContext, take = 100, filter: CentralFilter = {}) {
  assertCan(ctx, "cases:read");
  const where: Prisma.CourtNoticeWhereInput = {
    organizationId: ctx.organizationId,
    deletedAt: null,
    AND: [PUBLIC_NOTICE_FILTER, ...(filter.source ? [SOURCE_FILTER[filter.source]] : []), ...(filter.pendingOnly ? [PENDING] : [])],
    OR: [
      { caseId: null },
      { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } },
    ],
  };
  const [total, items] = await Promise.all([
    db.courtNotice.count({ where }),
    db.courtNotice.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }, { id: "asc" }],
      take: Math.max(1, Math.min(take, 200)),
      select: {
        id: true,
        title: true,
        content: true,
        kind: true,
        status: true,
        court: true,
        caseNumber: true,
        publishedAt: true,
        receivedAt: true,
        sourceSystem: true,
        courtCode: true,
        case: { select: { id: true, title: true, number: true } },
      },
    }),
  ]);
  return { total, items: items.map((item) => ({ ...item, content: item.content.slice(0, 8000), contentTruncated: item.content.length > 8000 })) };
}

/** Recorte público dentro de um processo; sigilo e vínculo são verificados antes da consulta. */
export async function listPublicDjenNoticesForCase(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const rows = await db.courtNotice.findMany({
    where: {
      organizationId: ctx.organizationId,
      caseId,
      deletedAt: null,
      ...PUBLIC_DJEN_NOTICE,
    },
    orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }, { id: "asc" }],
    take: 100,
    select: {
      id: true,
      title: true,
      content: true,
      kind: true,
      court: true,
      caseNumber: true,
      publishedAt: true,
      receivedAt: true,
    },
  });
  return rows.map((row) => ({ ...row, content: row.content.slice(0, 8000), contentTruncated: row.content.length > 8000 }));
}

/** Publicações do processo ainda não tratadas (nem processadas, nem descartadas). */
export async function countPendingPublicNoticesForCase(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  return db.courtNotice.count({ where: { organizationId: ctx.organizationId, caseId, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] }, ...PUBLIC_DJEN_NOTICE } });
}

/** Revisão manual para publicações públicas cujo número não encontrou processo automaticamente. */
export async function linkPublicDjenNoticeToCase(ctx: TenantContext, noticeId: string, caseId: string) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const notice = await db.courtNotice.findFirst({
    where: { id: noticeId, organizationId: ctx.organizationId, deletedAt: null, ...PUBLIC_DJEN_NOTICE },
    select: { id: true, title: true, caseId: true },
  });
  if (!notice) throw new NotFoundError("Publicação não encontrada.");
  if (notice.caseId && notice.caseId !== caseId) throw new ValidationError("Esta publicação já está vinculada a outro processo.");
  if (notice.caseId === caseId) return;
  await db.$transaction(async (tx) => {
    const updated = await tx.courtNotice.updateMany({
      where: { id: noticeId, organizationId: ctx.organizationId, caseId: null, deletedAt: null, ...PUBLIC_DJEN_NOTICE },
      data: { caseId },
    });
    if (updated.count !== 1) throw new ValidationError("A publicação foi alterada. Atualize a página e tente novamente.");
    await logCaseEvent(tx, ctx, caseId, { kind: "NOTICE_LINKED", title: `Publicação do DJEN vinculada: ${notice.title}`, description: "Vínculo revisado manualmente pela equipe." });
    await audit({ action: "public_djen.link_case", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: noticeId, metadata: { caseId }, meta: ctx.meta }, tx);
  });
}

/** Encerramento manual da publicação pública dentro da Central Judicial. */
export async function markPublicDjenNoticeProcessed(ctx: TenantContext, noticeId: string) {
  assertCan(ctx, "cases:write");
  const notice = await db.courtNotice.findFirst({ where: { id: noticeId, organizationId: ctx.organizationId, deletedAt: null, ...PUBLIC_DJEN_NOTICE }, select: { id: true, title: true, status: true, caseId: true } });
  if (!notice) throw new NotFoundError("Publicação não encontrada.");
  if (notice.status === "PROCESSED" || notice.status === "DISCARDED") throw new ConflictError("Esta publicação já foi encerrada.");
  await db.$transaction(async (tx) => {
    const updated = await tx.courtNotice.updateMany({ where: { id: noticeId, organizationId: ctx.organizationId, status: notice.status, deletedAt: null, ...PUBLIC_DJEN_NOTICE }, data: { status: "PROCESSED", processedAt: new Date(), processedById: ctx.userId } });
    if (updated.count !== 1) throw new ConflictError("A publicação foi alterada. Atualize a página e tente novamente.");
    if (notice.caseId) await logCaseEvent(tx, ctx, notice.caseId, { kind: "NOTICE_PROCESSED", title: `Publicação do DJEN tratada: ${notice.title}` });
    await audit({ action: "public_djen.process", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: noticeId, meta: ctx.meta }, tx);
  });
}
