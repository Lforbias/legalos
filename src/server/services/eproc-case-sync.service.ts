import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { EVOLUTION_EPROC_JOB_ORIGIN, EVOLUTION_EPROC_SYSTEM, assertEvolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";
import { EPROC_CASE_SYNC_COURTS, EPROC_PORTAL_TARGETS, EPROC_SECTIONS, eprocSectionTargetKey, getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { isValidCnj, onlyDigits } from "@/lib/validation/br-documents";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible, caseVisibility } from "./case.service";
import { audit } from "./audit.service";

/**
 * "Sincronizar" dentro do processo, usando o MESMO acesso do cofre (certificado + autenticador) que conecta o tribunal e
 * importa o acervo. Cria um trabalho SYNC_CASE na fila do robô; o worker faz login, consulta o processo e grava eventos e
 * documentos no próprio processo. Resposta no formato que o botão do processo já entende.
 */

/** J.TR do CNJ → tribunal (só os que têm captura eproc validada no adaptador: EPROC_CASE_SYNC_COURTS). */
const JTR_TO_COURT: Record<string, string> = { "826": "TJSP", "813": "TJMG", "402": "TRF2" };

function courtOf(kase: { number: string | null; court: string | null }): string | null {
  const named = kase.court?.toUpperCase().match(/\b(TJ[A-Z]{2}|TRF\d)\b/)?.[1];
  if (named) return named;
  const d = onlyDigits(kase.number ?? "");
  return d.length === 20 ? JTR_TO_COURT[d.slice(13, 16)] ?? null : null;
}

/**
 * 1º grau por padrão; acervo de 2º grau importado guarda o destino no evento de importação (fora do escopo do beta).
 * Com um eproc por UF (TRF2), o número CNJ escolhe o destino; se ele não disser, vale qualquer um que esteja conectado.
 */
function targetKeysFor(court: string, number: string) {
  const bySection = eprocSectionTargetKey(court, number);
  return bySection ? [bySection] : EPROC_PORTAL_TARGETS.filter((t) => t.courtCode === court && t.degree === "1").map((t) => t.key);
}

async function pickAccess(ctx: TenantContext, targetKey: string) {
  const where = { organizationId: ctx.organizationId, system: EVOLUTION_EPROC_SYSTEM, target: targetKey, enabled: true, status: { in: ["CONNECTED", "SYNCING"] } };
  // Primeiro o acesso da própria pessoa; no beta, se ela não tiver, usa um acesso conectado do escritório.
  return (await db.portalAccess.findFirst({ where: { ...where, userId: ctx.userId }, select: { id: true, userId: true } }))
    ?? (await db.portalAccess.findFirst({ where, orderBy: { lastLoginAt: "desc" }, select: { id: true, userId: true } }));
}

export async function requestEprocCaseSync(ctx: TenantContext, caseId: string) {
  assertEvolutionJudicialLoginEnabled();
  assertCan(ctx, "cases:write");
  const visible = await assertCaseVisible(ctx, caseId);
  const kase = await db.case.findFirst({
    where: { id: visible.id, organizationId: ctx.organizationId, deletedAt: null, ...caseVisibility(ctx) },
    select: { id: true, number: true, court: true },
  });
  if (!kase) throw new NotFoundError("Processo não encontrado.");
  if (!kase.number || !isValidCnj(kase.number)) throw new ValidationError("Este processo não tem um número CNJ válido para consultar no tribunal.");
  const court = courtOf(kase);
  const keys = court && EPROC_CASE_SYNC_COURTS.has(court) ? targetKeysFor(court, kase.number) : [];
  if (!keys.length) throw new ConflictError(`A busca de processos pelo eproc ainda não está disponível para este tribunal (só ${[...EPROC_CASE_SYNC_COURTS].join(", ")}).`);
  let targetKey = keys[0]!;
  let access: Awaited<ReturnType<typeof pickAccess>> = null;
  for (const key of keys) {
    access = await pickAccess(ctx, key);
    if (access) { targetKey = key; break; }
  }
  if (!access) throw new ConflictError(`Conecte o ${getEprocPortalTarget(targetKey)!.label} em Fontes e conexões (certificado + autenticador) e valide o login antes de sincronizar.`);

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`eproc-case-sync:${ctx.organizationId}:${caseId}`}))`;
    const open = await tx.robotJob.findFirst({
      where: { organizationId: ctx.organizationId, kind: "SYNC_CASE", status: { in: ["QUEUED", "RUNNING"] }, summary: { path: ["caseId"], equals: caseId } },
      select: { id: true, status: true, message: true },
    });
    if (open) return open;
    const job = await tx.robotJob.create({
      data: {
        organizationId: ctx.organizationId,
        accessId: access!.id,
        kind: "SYNC_CASE",
        message: "Na fila: aguardando o robô entrar no tribunal com o certificado do cofre.",
        summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, caseId, requestedBy: ctx.userId, terminalEvents: [{ at: new Date().toISOString(), level: "INFO", message: "Sincronização do processo solicitada." }] },
      },
      select: { id: true, status: true, message: true },
    });
    await audit({ action: "court.case_sync_request", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { target: targetKey, jobId: job.id, readOnly: true }, meta: ctx.meta }, tx);
    return job;
  });
}

type Summary = { caseSync?: { events?: number; documents?: number; transferredDocuments?: number; failedDocuments?: number; pendingDocuments?: number }; caseId?: string };

function present(job: { id: string; status: string; message: string | null; summary: unknown; createdAt: Date; finishedAt: Date | null }) {
  const s = (job.summary && typeof job.summary === "object" ? job.summary : {}) as Summary;
  return {
    id: job.id,
    caseId: s.caseId ?? null,
    status: job.status,
    message: job.message,
    progress: s.caseSync ? { events: s.caseSync.events, documents: s.caseSync.documents, transferredDocuments: s.caseSync.transferredDocuments, failedDocuments: s.caseSync.failedDocuments, pendingDocuments: s.caseSync.pendingDocuments } : null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

export async function getLatestEprocCaseSync(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const job = await db.robotJob.findFirst({
    where: { organizationId: ctx.organizationId, kind: "SYNC_CASE", summary: { path: ["caseId"], equals: caseId } },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, message: true, summary: true, createdAt: true, finishedAt: true },
  });
  return job ? present(job) : null;
}

export async function getEprocCaseSyncJob(ctx: TenantContext, jobId: string) {
  assertCan(ctx, "cases:read");
  const job = await db.robotJob.findFirst({
    where: { id: jobId, organizationId: ctx.organizationId, kind: "SYNC_CASE" },
    select: { id: true, status: true, message: true, summary: true, createdAt: true, finishedAt: true },
  });
  if (!job) throw new NotFoundError("Sincronização não encontrada.");
  const out = present(job);
  if (out.caseId) await assertCaseVisible(ctx, out.caseId);
  return out;
}

/** Padrão LIKE do número CNJ de um tribunal (ex.: TJSP → "_______-__.____.8.26.____"). */
export function cnjLikeForCourt(court: string): string | null {
  const uf = /^TJ([A-Z]{2,3})$/.exec(court)?.[1];
  const ufs = ["AC", "AL", "AP", "AM", "BA", "CE", "DFT", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SE", "SP", "TO"];
  if (uf) { const i = ufs.indexOf(uf); return i < 0 ? null : `_______-__.____.8.${String(i + 1).padStart(2, "0")}.____`; }
  const trf = /^TRF(\d)$/.exec(court)?.[1];
  if (trf) return `_______-__.____.4.0${trf}.____`;
  const trt = /^TRT(\d{1,2})$/.exec(court)?.[1];
  if (trt) return `_______-__.____.5.${trt.padStart(2, "0")}.____`;
  return null;
}

/**
 * Casos do escritório a buscar no eproc deste tribunal: importados do acervo, marcados como eproc ou já sincronizados e,
 * no 1º grau, também todo processo monitorado cujo número CNJ é deste tribunal (ex.: os importados do Astrea).
 * Os nunca sincronizados vêm primeiro.
 */
export async function eprocCaseIds(organizationId: string, court: string, targetKey: string, degree: "1" | "2" = "1") {
  const like = degree === "1" ? cnjLikeForCourt(court) : null;
  // TRF2/TRF4: o número diz a seção; o que é de outra UF não entra no lote deste destino.
  const others = Object.entries(EPROC_SECTIONS[court] ?? {}).filter(([, key]) => key !== targetKey).map(([section]) => section);
  const otherSections = others.length ? `\\.4\\.0[0-9]\\.(${others.join("|")})[0-9]{2}$` : null;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM cases c
    WHERE c.organization_id = ${organizationId}::uuid AND c.deleted_at IS NULL AND c.number IS NOT NULL AND c.court_monitoring
      AND (
        (lower(coalesce(c.court_system, '')) = 'eproc' AND upper(coalesce(c.court, '')) LIKE ${`%${court}%`})
        OR EXISTS (SELECT 1 FROM eproc_case_sync_states s WHERE s.case_id = c.id AND s.organization_id = c.organization_id AND s.target = ${targetKey})
        OR EXISTS (SELECT 1 FROM case_events e WHERE e.case_id = c.id AND e.organization_id = c.organization_id AND e.external_key LIKE ${`eproc-portfolio:${targetKey}:%`})
        OR (${like}::text IS NOT NULL AND c.number LIKE ${like ?? ""} AND c.status <> 'CLOSED' AND (${otherSections}::text IS NULL OR c.number !~ ${otherSections ?? ""}))
      )
    ORDER BY
      -- 1º os que com certeza estão neste eproc (acervo do advogado ou já sincronizados). Os demais (ex.: monitorados só
      -- pelo número do TJSP, muitos ainda no e-SAJ) vêm depois e não podem ocupar o lote antes deles.
      (EXISTS (SELECT 1 FROM case_events e2 WHERE e2.case_id = c.id AND e2.organization_id = c.organization_id AND e2.external_key LIKE ${`eproc-portfolio:${targetKey}:%`})
        OR EXISTS (SELECT 1 FROM eproc_case_sync_states s3 WHERE s3.case_id = c.id AND s3.organization_id = c.organization_id AND s3.target = ${targetKey})) DESC,
      -- dentro de cada grupo: nunca sincronizados primeiro, depois os sincronizados há mais tempo
      (SELECT max(s2.updated_at) FROM eproc_case_sync_states s2 WHERE s2.case_id = c.id AND s2.organization_id = c.organization_id AND s2.target = ${targetKey}) ASC NULLS FIRST,
      c.updated_at DESC
    LIMIT 2000`;
  return rows.map((r) => r.id).filter((id) => id);
}

/**
 * Processos que falharam no último lote deste acesso em que apareceram (ex.: ainda no e-SAJ, fora deste eproc).
 * O agendador os manda para o fim da fila, para não gastarem o lote seguinte antes dos que respondem.
 */
export async function recentEprocMisses(accessId: string, since: Date): Promise<Set<string>> {
  const jobs = await db.robotJob.findMany({
    where: { accessId, kind: "SYNC_CASE", createdAt: { gte: since }, summary: { path: ["batch"], equals: true } },
    select: { summary: true },
    orderBy: { createdAt: "asc" },
    take: 60,
  });
  const latest = new Map<string, boolean>();
  for (const j of jobs) {
    const results = (j.summary as { batchResults?: Record<string, { ok?: boolean } | null> } | null)?.batchResults;
    if (!results || typeof results !== "object" || Array.isArray(results)) continue;
    for (const [caseId, r] of Object.entries(results)) latest.set(caseId, Boolean(r?.ok));
  }
  return new Set([...latest].filter(([, ok]) => !ok).map(([id]) => id));
}

/** "Sincronizar todos": UM login e todos os processos eproc do escritório na mesma sessão (1 rodada de anexos por processo). */
export async function requestEprocBatchSync(ctx: TenantContext, accessId: string) {
  assertEvolutionJudicialLoginEnabled();
  assertCan(ctx, "integrations:manage");
  assertCan(ctx, "cases:write");
  const access = await db.portalAccess.findFirst({
    where: { id: accessId, organizationId: ctx.organizationId, system: EVOLUTION_EPROC_SYSTEM, enabled: true },
    select: { id: true, target: true, status: true },
  });
  if (!access) throw new NotFoundError("Acesso eproc não encontrado ou desligado.");
  if (!["CONNECTED", "SYNCING"].includes(access.status)) throw new ConflictError("Valide o login do tribunal antes de sincronizar os processos.");
  const target = getEprocPortalTarget(access.target);
  if (!target) throw new ConflictError("Destino eproc desconhecido.");
  if (!EPROC_CASE_SYNC_COURTS.has(target.courtCode)) throw new ConflictError(`A busca de processos ainda não está disponível para ${target.label}; neste tribunal o robô só confirma o login.`);
  const caseIds = await eprocCaseIds(ctx.organizationId, target.courtCode, target.key, target.degree);
  if (!caseIds.length) throw new ConflictError("Nenhum processo deste tribunal no LegalOS. Importe o acervo primeiro.");
  const open = await db.robotJob.findFirst({
    where: { organizationId: ctx.organizationId, accessId: access.id, kind: "SYNC_CASE", status: { in: ["QUEUED", "RUNNING"] }, summary: { path: ["batch"], equals: true } },
    select: { id: true },
  });
  if (open) return { jobId: open.id, total: caseIds.length };
  const job = await db.robotJob.create({
    data: {
      organizationId: ctx.organizationId,
      accessId: access.id,
      kind: "SYNC_CASE",
      message: `Na fila: sincronizar ${caseIds.length} processo(s) com um único login.`,
      summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, batch: true, caseIds, requestedBy: ctx.userId, terminalEvents: [{ at: new Date().toISOString(), level: "INFO", message: `Sincronização em lote solicitada: ${caseIds.length} processo(s).` }] },
    },
    select: { id: true },
  });
  await db.portalAccess.update({ where: { id: access.id }, data: { status: "SYNCING", statusMessage: `Sincronizando ${caseIds.length} processo(s) em lote.`, statusAt: new Date() } });
  await audit({ action: "court.case_sync_batch_request", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "portal_access", resourceId: access.id, metadata: { target: access.target, jobId: job.id, total: caseIds.length, readOnly: true }, meta: ctx.meta });
  return { jobId: job.id, total: caseIds.length };
}

export const EPROC_CASE_SYNC_ENGINE = () => (process.env.BOX_CASE_SYNC_ENGINE === "boxlab" ? "boxlab" : "vault");
