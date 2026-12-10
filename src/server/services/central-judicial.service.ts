import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, isYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { zonedToUtc } from "@/lib/dates/zoned";
import { dayStatus } from "@/lib/deadlines/calculator";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { caseVisibility, logCaseEvent } from "./case.service";
import { audit } from "./audit.service";

/**
 * Caixa de publicações da Central Judicial (no molde do Astrea): placar do dia, alerta de captura, tabela com
 * filtros, ações por linha e em lote. Fontes: DJEN por OAB, intimações dos painéis do PJe/eproc e as importadas do Astrea.
 */
const CENTRAL_SOURCES: Prisma.CourtNoticeWhereInput = {
  source: "IMPORTED",
  OR: [{ sourceSystem: "djen", originKind: "DJEN_PUBLICATION" }, { sourceSystem: { in: ["pje", "eproc"] }, originKind: "PRIVATE_COMMUNICATION" }, { sourceSystem: "astrea" }],
};
const DIARIO: Prisma.CourtNoticeWhereInput = { OR: [{ sourceSystem: "djen" }, { sourceSystem: "astrea" }] };
const INTIMACAO: Prisma.CourtNoticeWhereInput = { sourceSystem: { in: ["pje", "eproc"] } };
const OPEN: Prisma.CourtNoticeWhereInput = { status: { notIn: ["PROCESSED", "DISCARDED"] } };

export const CENTRAL_PAGE_SIZE = 50;

export type CentralStatus = "pendente" | "tratada" | "descartada" | "todas";
export type CentralQuery = {
  q?: string;
  status?: CentralStatus;
  tipo?: "diario" | "intimacao";
  vinculada?: "sim" | "nao";
  tribunal?: string;
  responsavel?: string;
  de?: string;
  ate?: string;
  pagina?: number;
};

/** Lê os parâmetros da URL sem confiar neles: valores fora da lista viram "sem filtro". */
export function parseCentralQuery(sp: Record<string, string | string[] | undefined>): CentralQuery {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k])?.trim() || undefined;
  const pick = <T extends string>(k: string, allowed: readonly T[]) => { const v = one(k); return v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined; };
  const ymd = (k: string) => { const v = one(k); return v && isYmd(v) ? v : undefined; };
  const page = Number(one("pagina") ?? 1);
  const q = one("q");
  const tribunal = one("tribunal");
  const responsavel = one("responsavel");
  return {
    ...(q ? { q: q.slice(0, 120) } : {}),
    status: pick("status", ["pendente", "tratada", "descartada", "todas"] as const) ?? "pendente",
    ...(pick("tipo", ["diario", "intimacao"] as const) ? { tipo: pick("tipo", ["diario", "intimacao"] as const) } : {}),
    ...(pick("vinculada", ["sim", "nao"] as const) ? { vinculada: pick("vinculada", ["sim", "nao"] as const) } : {}),
    ...(tribunal && /^[A-Z0-9]{2,8}$/.test(tribunal) ? { tribunal } : {}),
    ...(responsavel && /^[0-9a-f-]{36}$/i.test(responsavel) ? { responsavel } : {}),
    ...(ymd("de") ? { de: ymd("de") } : {}),
    ...(ymd("ate") ? { ate: ymd("ate") } : {}),
    pagina: Number.isFinite(page) && page >= 1 ? Math.min(Math.floor(page), 1000) : 1,
  };
}

function baseWhere(ctx: TenantContext): Prisma.CourtNoticeWhereInput {
  return { organizationId: ctx.organizationId, deletedAt: null, AND: [CENTRAL_SOURCES, { OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] }] };
}

export function centralWhere(ctx: TenantContext, query: CentralQuery): Prisma.CourtNoticeWhereInput {
  const and: Prisma.CourtNoticeWhereInput[] = [];
  const status = query.status ?? "pendente";
  if (status === "pendente") and.push(OPEN);
  if (status === "tratada") and.push({ status: "PROCESSED" });
  if (status === "descartada") and.push({ status: "DISCARDED" });
  if (query.tipo === "diario") and.push(DIARIO);
  if (query.tipo === "intimacao") and.push(INTIMACAO);
  if (query.vinculada === "sim") and.push({ caseId: { not: null } });
  if (query.vinculada === "nao") and.push({ caseId: null });
  if (query.tribunal) and.push({ courtCode: query.tribunal });
  if (query.responsavel) and.push({ case: { members: { some: { userId: query.responsavel, role: "RESPONSIBLE" } } } });
  if (query.de) and.push({ publishedAt: { gte: ymdToDate(query.de) } });
  if (query.ate) and.push({ publishedAt: { lte: ymdToDate(query.ate) } });
  if (query.q) {
    const digits = query.q.replace(/\D/g, "");
    and.push({ OR: [
      { title: { contains: query.q, mode: "insensitive" } },
      { content: { contains: query.q, mode: "insensitive" } },
      { court: { contains: query.q, mode: "insensitive" } },
      { case: { title: { contains: query.q, mode: "insensitive" } } },
      ...(digits.length >= 7 ? [{ caseNumber: { contains: digits } }, { caseNumber: { contains: query.q } }] : []),
    ] });
  }
  const base = baseWhere(ctx);
  return { ...base, AND: [...(base.AND as Prisma.CourtNoticeWhereInput[]), ...and] };
}

/**
 * Data de publicação no DJEN: o primeiro dia útil seguinte à disponibilização (Lei 11.419/2006, art. 4º, § 3º).
 * Considera só fins de semana e feriados nacionais; feriados locais do tribunal não entram.
 */
export function djenPublicationDate(availableYmd: string): string {
  let d = addDays(availableYmd, 1);
  for (let i = 0; i < 15 && !dayStatus(d, { applyRecess: false }).business; i++) d = addDays(d, 1);
  return d;
}

const ymdOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function listCentral(ctx: TenantContext, query: CentralQuery) {
  assertCan(ctx, "cases:read");
  const where = centralWhere(ctx, query);
  const page = query.pagina ?? 1;
  const [total, rows] = await Promise.all([
    db.courtNotice.count({ where }),
    db.courtNotice.findMany({
      where,
      orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * CENTRAL_PAGE_SIZE,
      take: CENTRAL_PAGE_SIZE,
      select: {
        id: true, title: true, content: true, kind: true, status: true, court: true, courtCode: true, caseNumber: true,
        publishedAt: true, receivedAt: true, sourceSystem: true, professionalId: true, discardReason: true, officialAckState: true,
        case: { select: { id: true, title: true, number: true, members: { where: { role: "RESPONSIBLE" }, select: { user: { select: { id: true, name: true } } } }, parties: { where: { clientId: { not: null } }, select: { name: true }, take: 1 } } },
      },
    }),
  ]);
  const profIds = [...new Set(rows.map((r) => r.professionalId).filter((v): v is string => Boolean(v)))];
  const profs = profIds.length ? await db.professionalIdentity.findMany({ where: { id: { in: profIds }, organizationId: ctx.organizationId }, select: { id: true, name: true } }) : [];
  const profName = new Map(profs.map((p) => [p.id, p.name]));
  const items = rows.map((r) => {
    const available = ymdOf(r.publishedAt);
    return {
      id: r.id,
      title: r.title,
      kind: r.kind,
      status: r.status,
      court: r.court,
      courtCode: r.courtCode,
      caseNumber: r.caseNumber,
      sourceSystem: r.sourceSystem,
      discardReason: r.discardReason,
      officialAckState: r.officialAckState,
      tipo: r.sourceSystem === "pje" || r.sourceSystem === "eproc" ? ("intimacao" as const) : ("diario" as const),
      divulgadoEm: available,
      publicadoEm: r.sourceSystem === "djen" && available ? djenPublicationDate(available) : null,
      capturadoEm: ymdOf(r.receivedAt),
      nomePesquisado: r.professionalId ? profName.get(r.professionalId) ?? null : null,
      excerpt: r.content.replace(/\s+/g, " ").trim().slice(0, 400),
      content: r.content.slice(0, 20_000),
      case: r.case ? { id: r.case.id, title: r.case.title, number: r.case.number, responsible: r.case.members.map((m) => m.user.name).filter(Boolean).join(", ") || null, client: r.case.parties[0]?.name ?? null } : null,
    };
  });
  return { total, page, pageSize: CENTRAL_PAGE_SIZE, pages: Math.max(1, Math.ceil(total / CENTRAL_PAGE_SIZE)), items };
}
export type CentralItem = Awaited<ReturnType<typeof listCentral>>["items"][number];

/** Placar do topo: o que entrou, foi tratado e descartado hoje (no fuso do escritório) e a semana em barras. */
export async function centralScoreboard(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "cases:read");
  const tz = ctx.timezone || "America/Sao_Paulo";
  const today = todayYmd(tz, now);
  const dayStart = zonedToUtc(today, "00:00", tz);
  const base = baseWhere(ctx);
  const and = (extra: Prisma.CourtNoticeWhereInput): Prisma.CourtNoticeWhereInput => ({ ...base, AND: [...(base.AND as Prisma.CourtNoticeWhereInput[]), extra] });
  const weekStart = addDays(today, -6);
  const [pendingToday, processedToday, discardedToday, pendingTotal, weekRows] = await Promise.all([
    db.courtNotice.count({ where: and({ AND: [OPEN, { receivedAt: ymdToDate(today) }] }) }),
    db.courtNotice.count({ where: and({ status: "PROCESSED", processedAt: { gte: dayStart } }) }),
    db.courtNotice.count({ where: and({ status: "DISCARDED", processedAt: { gte: dayStart } }) }),
    db.courtNotice.count({ where: and(OPEN) }),
    db.courtNotice.groupBy({ by: ["receivedAt", "status"], where: and({ receivedAt: { gte: ymdToDate(weekStart) } }), _count: { _all: true } }),
  ]);
  const week = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(weekStart, i);
    const rows = weekRows.filter((r) => ymdOf(r.receivedAt) === day);
    const received = rows.reduce((s, r) => s + r._count._all, 0);
    const pending = rows.filter((r) => r.status !== "PROCESSED" && r.status !== "DISCARDED").reduce((s, r) => s + r._count._all, 0);
    return { day, received, pending };
  });
  return { today, pendingToday, processedToday, discardedToday, pendingTotal, week };
}

/** Problemas de captura que a equipe precisa ver (no lugar de uma caixa vazia que parece "tudo em dia"). */
export async function centralCaptureAlerts(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "cases:read");
  const alerts: { title: string; detail: string }[] = [];
  const monitors = await db.djenMonitor.findMany({ where: { organizationId: ctx.organizationId }, select: { label: true, oabNumber: true, oabUf: true, enabled: true, lastStatus: true, lastMessage: true, lastSuccessAt: true } });
  if (!monitors.some((m) => m.enabled)) alerts.push({ title: "Nenhuma OAB monitorada no DJEN", detail: "Sem OAB ativa, as publicações do Diário não chegam. Cadastre em Integrações → DJEN." });
  const STALE_MS = 6 * 3_600_000;
  for (const m of monitors.filter((x) => x.enabled)) {
    const who = `${m.label} (OAB ${m.oabUf} ${m.oabNumber})`;
    if (m.lastStatus === "ERROR") alerts.push({ title: `${who} não está sendo monitorada`, detail: m.lastMessage?.slice(0, 200) || "A última consulta ao DJEN falhou." });
    else if (!m.lastSuccessAt || now.getTime() - m.lastSuccessAt.getTime() > STALE_MS) alerts.push({ title: `${who} sem consulta recente ao DJEN`, detail: m.lastSuccessAt ? `Última consulta bem-sucedida há ${Math.round((now.getTime() - m.lastSuccessAt.getTime()) / 3_600_000)} h.` : "Ainda não houve consulta bem-sucedida." });
  }
  const accesses = await db.portalAccess.findMany({ where: { organizationId: ctx.organizationId, enabled: true, status: { notIn: ["CONNECTED", "CONNECTING", "PENDING", "QUEUED"] } }, select: { label: true, statusMessage: true } });
  for (const a of accesses.slice(0, 5)) alerts.push({ title: `${a.label}: o robô não está capturando`, detail: a.statusMessage?.slice(0, 200) || "Verifique em Fontes e conexões." });
  if (accesses.length > 5) alerts.push({ title: `Mais ${accesses.length - 5} tribunal(is) com problema de captura`, detail: "Veja todos em Fontes e conexões." });
  return alerts;
}

/** Opções dos filtros: tribunais que aparecem na caixa e responsáveis de processo do escritório. */
export async function centralFilterOptions(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  const [courts, responsibles] = await Promise.all([
    db.courtNotice.groupBy({ by: ["courtCode"], where: { ...baseWhere(ctx), courtCode: { not: null } }, _count: { _all: true } }),
    db.caseMember.findMany({ where: { organizationId: ctx.organizationId, role: "RESPONSIBLE" }, distinct: ["userId"], select: { user: { select: { id: true, name: true } } } }),
  ]);
  return {
    tribunais: courts.map((c) => c.courtCode!).filter(Boolean).sort(),
    responsaveis: responsibles.map((r) => r.user).filter((u) => u.name).sort((a, b) => a.name!.localeCompare(b.name!, "pt-BR")),
  };
}

/** Conclui (tratada) ou descarta publicações, uma ou várias. Só as ainda abertas mudam; devolve quantas mudaram. */
export async function closeCentralNotices(ctx: TenantContext, ids: string[], action: "tratar" | "descartar", reason?: string) {
  assertCan(ctx, "cases:write");
  const unique = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200);
  if (!unique.length) throw new ValidationError("Selecione ao menos uma publicação.");
  const cleanReason = reason?.trim().slice(0, 300) || null;
  const base = baseWhere(ctx);
  const rows = await db.courtNotice.findMany({ where: { ...base, AND: [...(base.AND as Prisma.CourtNoticeWhereInput[]), OPEN, { id: { in: unique } }] }, select: { id: true, title: true, caseId: true, status: true } });
  if (!rows.length) {
    if (unique.length === 1) {
      const exists = await db.courtNotice.count({ where: { ...base, id: unique[0] } });
      if (!exists) throw new NotFoundError("Publicação não encontrada.");
      throw new ConflictError("Esta publicação já foi encerrada.");
    }
    return 0;
  }
  const status = action === "tratar" ? "PROCESSED" : "DISCARDED";
  const now = new Date();
  let changed = 0;
  await db.$transaction(async (tx) => {
    for (const n of rows) {
      const updated = await tx.courtNotice.updateMany({ where: { id: n.id, organizationId: ctx.organizationId, status: n.status, deletedAt: null }, data: { status, processedAt: now, processedById: ctx.userId, ...(action === "descartar" ? { discardReason: cleanReason } : {}) } });
      if (updated.count !== 1) continue;
      changed++;
      if (n.caseId) await logCaseEvent(tx, ctx, n.caseId, { kind: "NOTICE_PROCESSED", title: `${action === "tratar" ? "Publicação tratada" : "Publicação descartada"}: ${n.title}`, ...(cleanReason ? { description: `Motivo: ${cleanReason}` } : {}) });
      await audit({ action: action === "tratar" ? "central.notice.process" : "central.notice.discard", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: n.id, ...(cleanReason ? { metadata: { reason: cleanReason } } : {}), meta: ctx.meta }, tx);
    }
  });
  return changed;
}

/** Reabre uma publicação tratada ou descartada por engano. */
export async function reopenCentralNotice(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:write");
  const base = baseWhere(ctx);
  const updated = await db.courtNotice.updateMany({ where: { ...base, AND: [...(base.AND as Prisma.CourtNoticeWhereInput[]), { id, status: { in: ["PROCESSED", "DISCARDED"] } }] }, data: { status: "NEW", processedAt: null, processedById: null, discardReason: null } });
  if (updated.count !== 1) throw new ConflictError("A publicação não está encerrada ou não foi encontrada.");
  await audit({ action: "central.notice.reopen", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: id, meta: ctx.meta });
}

/** Linhas da planilha (Excel) com o mesmo filtro da tela, até 5.000. */
export async function exportCentralRows(ctx: TenantContext, query: CentralQuery) {
  assertCan(ctx, "cases:read");
  const headers = ["Divulgado em", "Publicado em", "Tipo", "Tribunal", "Órgão", "Processo", "Cliente/título", "Responsável", "Nome pesquisado", "Status", "Texto"];
  const rows: string[][] = [];
  const STATUS: Record<string, string> = { NEW: "Não tratada", DISTRIBUTED: "Não tratada", PROCESSED: "Tratada", DISCARDED: "Descartada" };
  const br = (ymd: string | null) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : "");
  for (let pagina = 1; pagina <= 100; pagina++) {
    const page = await listCentral(ctx, { ...query, pagina });
    for (const it of page.items) rows.push([br(it.divulgadoEm), br(it.publicadoEm), it.tipo === "intimacao" ? "Intimação eletrônica" : "Diário oficial", it.courtCode ?? "", it.court ?? "", it.caseNumber ?? it.case?.number ?? "", it.case?.client ?? it.case?.title ?? "", it.case?.responsible ?? "", it.nomePesquisado ?? "", STATUS[it.status] ?? it.status, it.excerpt]);
    if (pagina >= page.pages) break;
  }
  return { headers, rows };
}
