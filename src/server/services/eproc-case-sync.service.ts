import { randomUUID } from "node:crypto";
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
 * Destinos de 1º grau do tribunal. Com um eproc por UF (TRF2), o número CNJ escolhe o destino; se ele não disser, vale
 * qualquer um que esteja conectado.
 */
function targetKeysFor(court: string, number: string) {
  const bySection = eprocSectionTargetKey(court, number);
  return bySection ? [bySection] : EPROC_PORTAL_TARGETS.filter((t) => t.courtCode === court && t.degree === "1").map((t) => t.key);
}

/** O eproc respondeu que o número não existe naquele sistema (mensagem do adaptador, também nos registros antigos). */
export const isEprocNotFound = (message: string | null | undefined) => /processo \S+ n[ãa]o foi encontrado neste sistema/i.test(message ?? "");

/**
 * "Não encontrado" que não é falha: no 2º grau, processo que não nasceu no tribunal e não teve recurso; no 1º grau,
 * processo que nasce no tribunal (origem 0000 no CNJ) e não poderia estar lá.
 */
export function isExpectedAbsence(degree: string | undefined, number: string | null | undefined, message: string | null | undefined): boolean {
  const startsAtCourt = onlyDigits(number ?? "").slice(16) === "0000";
  return isEprocNotFound(message) && (degree === "2" ? !startsAtCourt : startsAtCourt);
}

/** Andamento que diz que os autos subiram: é o sinal (além do acervo e de busca anterior) para procurar no 2º grau. */
const APPEAL_SIGNAL = "(remetid[oa]s?|remessa).{0,80}(tribunal de justi|2.{0,2} ?grau|segundo grau|segunda inst|grau de recurso|inst[âa]ncia superior)|em grau de recurso|distribu[ií]d[oa].{0,40}(2.{0,2} ?grau|segundo grau)";

async function hasAppealSignal(organizationId: string, caseId: string): Promise<boolean> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT e.id FROM case_events e WHERE e.organization_id = ${organizationId}::uuid AND e.case_id = ${caseId}::uuid
      AND (e.title ~* ${APPEAL_SIGNAL} OR coalesce(e.description, '') ~* ${APPEAL_SIGNAL}) LIMIT 1`;
  return rows.length > 0;
}

/** Destinos em que este processo já apareceu (acervo importado ou busca anterior). */
async function knownTargets(organizationId: string, caseId: string): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ target: string }[]>`
    SELECT s.target FROM eproc_case_sync_states s WHERE s.organization_id = ${organizationId}::uuid AND s.case_id = ${caseId}::uuid
    UNION SELECT split_part(e.external_key, ':', 2) FROM case_events e
    WHERE e.organization_id = ${organizationId}::uuid AND e.case_id = ${caseId}::uuid AND e.external_key LIKE ${"eproc-portfolio:%"}`;
  return new Set(rows.map((r) => r.target));
}

/**
 * Graus a consultar: o 1º (salvo processo que nasce no tribunal, origem 0000 no CNJ) e o 2º quando o número, o acervo,
 * uma busca anterior ou um andamento de remessa dizem que o processo está lá.
 */
async function degreesFor(organizationId: string, caseId: string, court: string, number: string) {
  const second = EPROC_PORTAL_TARGETS.filter((t) => t.courtCode === court && t.degree === "2").map((t) => t.key);
  const first = targetKeysFor(court, number);
  if (!second.length) return [first];
  const startsAtCourt = onlyDigits(number).slice(16) === "0000";
  const known = await knownTargets(organizationId, caseId);
  const useSecond = startsAtCourt || second.some((key) => known.has(key)) || (await hasAppealSignal(organizationId, caseId));
  return [...(startsAtCourt ? [] : [first]), ...(useSecond ? [second] : [])];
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
  const degrees = court && EPROC_CASE_SYNC_COURTS.has(court) ? (await degreesFor(ctx.organizationId, caseId, court, kase.number)).filter((keys) => keys.length) : [];
  if (!degrees.length) throw new ConflictError(`A busca de processos pelo eproc ainda não está disponível para este tribunal (só ${[...EPROC_CASE_SYNC_COURTS].join(", ")}).`);
  const picked: { target: string; accessId: string }[] = [];
  const missing: string[] = [];
  for (const keys of degrees) {
    let found = false;
    for (const key of keys) {
      const access = await pickAccess(ctx, key);
      if (access) { picked.push({ target: key, accessId: access.id }); found = true; break; }
    }
    if (!found) missing.push(getEprocPortalTarget(keys[0]!)!.label);
  }
  if (!picked.length) throw new ConflictError(`Conecte o ${missing.join(" e o ")} em Fontes e conexões (certificado + autenticador) e valide o login antes de sincronizar.`);

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`eproc-case-sync:${ctx.organizationId}:${caseId}`}))`;
    const open = await tx.robotJob.findFirst({
      where: { organizationId: ctx.organizationId, kind: "SYNC_CASE", status: { in: ["QUEUED", "RUNNING"] }, summary: { path: ["caseId"], equals: caseId } },
      select: { id: true, status: true, message: true },
    });
    if (open) return open;
    // um trabalho por grau (cada um é um login num endereço); o grupo junta os resultados na tela do processo
    const group = picked.length > 1 ? randomUUID() : undefined;
    const jobs: { id: string; status: string; message: string | null }[] = [];
    for (const { target, accessId } of picked) {
      const job = await tx.robotJob.create({
        data: {
          organizationId: ctx.organizationId,
          accessId,
          kind: "SYNC_CASE",
          message: "Na fila: aguardando o robô entrar no tribunal com o certificado do cofre.",
          summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, caseId, requestedBy: ctx.userId, ...(group ? { group } : {}), ...(missing.length ? { notConnected: missing } : {}), terminalEvents: [{ at: new Date().toISOString(), level: "INFO", message: "Sincronização do processo solicitada." }] },
        },
        select: { id: true, status: true, message: true },
      });
      await audit({ action: "court.case_sync_request", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { target, jobId: job.id, readOnly: true }, meta: ctx.meta }, tx);
      jobs.push(job);
    }
    return jobs[0]!;
  });
}

type Summary = { caseSync?: { events?: number; documents?: number; transferredDocuments?: number; failedDocuments?: number; pendingDocuments?: number }; caseId?: string; group?: string; notConnected?: string[] };

const JOB_SELECT = { id: true, status: true, message: true, summary: true, createdAt: true, finishedAt: true, access: { select: { target: true } } } as const;
type JobRow = { id: string; status: string; message: string | null; summary: unknown; createdAt: Date; finishedAt: Date | null; access: { target: string } };

const summaryOf = (job: JobRow) => (job.summary && typeof job.summary === "object" ? job.summary : {}) as Summary;

function present(job: JobRow) {
  const s = summaryOf(job);
  const notConnected = s.notConnected?.length && !["QUEUED", "RUNNING"].includes(job.status) ? ` Não consultado (sem acesso conectado): ${s.notConnected.join(", ")}.` : "";
  return {
    id: job.id,
    caseId: s.caseId ?? null,
    label: getEprocPortalTarget(job.access.target)?.label ?? "eproc",
    status: job.status,
    message: job.message === null ? null : job.message + notConnected,
    progress: s.caseSync ? { events: s.caseSync.events, documents: s.caseSync.documents, transferredDocuments: s.caseSync.transferredDocuments, failedDocuments: s.caseSync.failedDocuments, pendingDocuments: s.caseSync.pendingDocuments } : null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

/** Consulta nos dois graus = dois trabalhos: a tela recebe um só, e uma falha num grau não some atrás do sucesso no outro. */
async function presentGroup(organizationId: string, job: JobRow) {
  const { group, caseId } = summaryOf(job);
  if (!group || !caseId) return present(job);
  const jobs: JobRow[] = await db.robotJob.findMany({
    where: { organizationId, kind: "SYNC_CASE", AND: [{ summary: { path: ["caseId"], equals: caseId } }, { summary: { path: ["group"], equals: group } }] },
    select: JOB_SELECT,
  });
  const parts = jobs.sort((a, b) => a.access.target.localeCompare(b.access.target)).map(present);
  // "não encontrado" num grau não derruba o conjunto quando o outro grau trouxe o processo
  const found = parts.some((p) => p.status === "DONE" && !isEprocNotFound(p.message));
  const counted = found ? parts.filter((p) => !(p.status === "FAILED" && isEprocNotFound(p.message))) : parts;
  const status = ["RUNNING", "QUEUED", "FAILED", "WAITING_PERSON", "CANCELED"].find((st) => counted.some((p) => p.status === st)) ?? (found ? "DONE" : job.status);
  const done = parts.flatMap((p) => (p.progress ? [p.progress] : []));
  const sum = (k: "events" | "documents" | "transferredDocuments" | "failedDocuments" | "pendingDocuments") => done.reduce((total, p) => total + (p[k] ?? 0), 0);
  return {
    ...present(job),
    label: "eproc",
    status,
    message: parts.map((p) => `${p.label}: ${p.message ?? "na fila"}`).join(" · "),
    progress: done.length ? { events: sum("events"), documents: sum("documents"), transferredDocuments: sum("transferredDocuments"), failedDocuments: sum("failedDocuments"), pendingDocuments: sum("pendingDocuments") } : null,
  };
}

export async function getLatestEprocCaseSync(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const job = await db.robotJob.findFirst({
    where: { organizationId: ctx.organizationId, kind: "SYNC_CASE", summary: { path: ["caseId"], equals: caseId } },
    orderBy: { createdAt: "desc" },
    select: JOB_SELECT,
  });
  return job ? presentGroup(ctx.organizationId, job) : null;
}

export async function getEprocCaseSyncJob(ctx: TenantContext, jobId: string) {
  assertCan(ctx, "cases:read");
  const job = await db.robotJob.findFirst({
    where: { id: jobId, organizationId: ctx.organizationId, kind: "SYNC_CASE" },
    select: JOB_SELECT,
  });
  if (!job) throw new NotFoundError("Sincronização não encontrada.");
  const caseId = summaryOf(job).caseId;
  if (caseId) await assertCaseVisible(ctx, caseId);
  return presentGroup(ctx.organizationId, job);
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
 * Casos do escritório a buscar no eproc deste tribunal. Cada um só entra no grau em que pode existir:
 *  - já visto neste destino (acervo importado ou busca anterior): sempre;
 *  - 1º grau: processo cujo número CNJ é deste tribunal (ex.: os importados do Astrea) e que não nasce no tribunal;
 *  - 2º grau: o que nasce no tribunal (origem 0000) ou tem andamento de remessa ao tribunal. O carimbo "eproc"/"esaj"
 *    não diz o grau, então sozinho não leva um processo ao 2º.
 * Os nunca sincronizados vêm primeiro.
 */
export async function eprocCaseIds(organizationId: string, court: string, targetKey: string, degree: "1" | "2" = "1") {
  const like = cnjLikeForCourt(court);
  const bornAtCourt = "%.0000";
  const twoDegrees = EPROC_PORTAL_TARGETS.some((t) => t.courtCode === court && t.degree === "2");
  const stamps = court === "TJSP" ? ["eproc", "esaj"] : ["eproc"];
  // TRF2/TRF4: o número diz a seção; o que é de outra UF não entra no lote deste destino.
  const others = Object.entries(EPROC_SECTIONS[court] ?? {}).filter(([, key]) => key !== targetKey).map(([section]) => section);
  const otherSections = others.length ? `\\.4\\.0[0-9]\\.(${others.join("|")})[0-9]{2}$` : null;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM cases c
    WHERE c.organization_id = ${organizationId}::uuid AND c.deleted_at IS NULL AND c.number IS NOT NULL AND c.court_monitoring
      AND (
        EXISTS (SELECT 1 FROM eproc_case_sync_states s WHERE s.case_id = c.id AND s.organization_id = c.organization_id AND s.target = ${targetKey})
        OR EXISTS (SELECT 1 FROM case_events e WHERE e.case_id = c.id AND e.organization_id = c.organization_id AND e.external_key LIKE ${`eproc-portfolio:${targetKey}:%`})
        OR (
          (${like}::text IS NULL OR c.number LIKE ${like ?? ""})
          AND (${otherSections}::text IS NULL OR c.number !~ ${otherSections ?? ""})
          AND (
            (lower(coalesce(c.court_system, '')) = ANY(${stamps}::text[]) AND upper(coalesce(c.court, '')) LIKE ${`%${court}%`})
            OR (${like !== null} AND c.status <> 'CLOSED')
          )
          AND CASE WHEN NOT ${twoDegrees} THEN true
            WHEN ${degree} = '1' THEN c.number NOT LIKE ${bornAtCourt}
            ELSE c.number LIKE ${bornAtCourt} OR EXISTS (SELECT 1 FROM case_events r WHERE r.case_id = c.id AND r.organization_id = c.organization_id
              AND (r.title ~* ${APPEAL_SIGNAL} OR coalesce(r.description, '') ~* ${APPEAL_SIGNAL}))
          END
        )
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
 * Processos deste destino com anexos ainda por baixar: pendentes (que continuam na lista do tribunal) ou com falha em
 * menos de 3 tentativas. A busca automática volta neles sem esperar o lote do dia seguinte.
 */
export async function eprocPendingCaseIds(organizationId: string, targetKey: string): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ case_id: string }[]>`
    SELECT s.case_id FROM eproc_case_sync_states s
    WHERE s.organization_id = ${organizationId}::uuid AND s.target = ${targetKey} AND EXISTS (
      SELECT 1 FROM jsonb_each(coalesce(s.state->'documents', '{}'::jsonb)) d
      WHERE d.value->>'unlisted' IS NULL AND (d.value->>'status' = 'pending'
        OR (d.value->>'status' = 'failed' AND coalesce((d.value->>'attempts')::int, 0) < 3)))`;
  return new Set(rows.map((r) => r.case_id));
}

/**
 * Último resultado de cada processo já tentado nos lotes deste acesso (`false` = falhou, ex.: ainda no e-SAJ).
 * O agendador põe os nunca tentados na frente e os que falharam no fim.
 */
export async function recentEprocResults(accessId: string, since: Date): Promise<Map<string, boolean>> {
  const jobs = await db.robotJob.findMany({
    where: { accessId, kind: "SYNC_CASE", createdAt: { gte: since }, summary: { path: ["batch"], equals: true } },
    select: { summary: true },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const latest = new Map<string, boolean>();
  // do mais antigo para o mais novo: vale o último resultado de cada processo
  for (const j of jobs.reverse()) {
    const results = (j.summary as { batchResults?: Record<string, { ok?: boolean } | null> } | null)?.batchResults;
    if (!results || typeof results !== "object" || Array.isArray(results)) continue;
    for (const [caseId, r] of Object.entries(results)) latest.set(caseId, Boolean(r?.ok));
  }
  return latest;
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
