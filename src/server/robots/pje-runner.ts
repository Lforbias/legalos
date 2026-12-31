import { createHash } from "node:crypto";
import type { Page } from "playwright-core";
import { Prisma } from "@prisma/client";
import { BOX_AVAILABLE } from "@/lib/box-retirement";
import {
  evolutionJudicialLoginEnabled,
  EVOLUTION_PJE_JOB_ORIGIN,
  EVOLUTION_EPROC_JOB_ORIGIN,
  EVOLUTION_EPROC_SYSTEM,
  EVOLUTION_ESAJ_JOB_ORIGIN,
  ESAJ_SYSTEM,
  ESAJ_TARGET_KEY,
  ESAJ_JOB_TTL_MS,
  ESAJ_JOB_EXPIRED,
} from "@/lib/evolution-judicial-login";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { loginPje, type LoginOutcome } from "@/lib/robots/pje/login";
import { loginEprocPortal } from "@/lib/robots/eproc/login";
import { observeEprocPanel, type EprocPanelObservation } from "@/lib/robots/eproc/panel";
import { getTjmgReportLink, readTjmgReport, TJMG_REPORT_LABELS } from "@/lib/robots/eproc/report";
import { encryptSecret } from "@/lib/security/totp";
import { MAX_ATTEMPTS, eprocCertificateRetry, mapOutcome, retryWaitMs, transientDelayMs, type Mapped } from "@/lib/robots/pje/outcome";
import { failureCodeForLogin } from "@/lib/judicial/robot-evidence";
import { recordEvidence } from "@/server/judicial/evidence.service";
import { probePjePanel } from "@/lib/robots/pje/panel";
import { CertificateOpenError, createA1Signer } from "@/lib/robots/pje/pjeoffice";
import { getPjeTarget, PJE_TARGETS, type PjeTarget } from "@/lib/robots/pje/targets";
import { EPROC_CASE_SYNC_COURTS, EPROC_PORTAL_TARGETS, eprocAllowedOrigins, getEprocPortalTarget } from "@/lib/robots/eproc/targets";
import { openBytes, certKey } from "@/lib/security/pfx";
import { audit } from "@/server/services/audit.service";
import { ROBOT_HEARTBEAT_JOB, sanitizeError } from "@/server/job-runs";
import { effectiveCredential, isRegionalPjeTarget, type PortalSecret } from "@/server/services/portal-access.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { getCertificateMaterial } from "@/server/services/certificate.service";
import { PJE_SSO_ORIGIN } from "@/lib/robots/pje/targets";
import { discoverEprocPortfolio, type EprocPortfolioDiscovery } from "@/lib/robots/eproc/portfolio";
import { isValidCnj } from "@/lib/validation/br-documents";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { syncEprocCase, type CaseSyncSummary } from "@/server/robots/eproc-case-sync";
import { eprocCaseIds, eprocPendingCaseIds, recentEprocResults, isExpectedAbsence } from "@/server/services/eproc-case-sync.service";
import { syncPjeKzAcervo, type KzAcervoSummary } from "@/server/robots/pje-kz-sync";
import { isKzTarget, kzClientFor, KzApiError } from "@/lib/robots/pje/kz-api";
import { proxyAppliesTo } from "@/lib/robots/proxy";
import { readEprocNotices } from "@/lib/robots/eproc/notices";
import { runEsajJob } from "@/server/robots/esaj-runner";
import { inboxEprocNotices } from "@/server/robots/eproc-notices";
import { dropPjeSso, expirePjeSession, loadPjeSession, loadPjeSso, openPjeHttpSession, savePjeSession, savePjeSso } from "@/server/robots/pje-session";

/**
 * Executor da fila do robô. Pega UM trabalho por vez (FOR UPDATE SKIP LOCKED), abre o navegador, faz o login no portal e
 * grava o resultado em linguagem simples. Regras que protegem a conta do advogado:
 *  - senha/CPF recusado → para e pede correção (nunca repete);
 *  - bloqueio ou excesso de tentativas → para e DESLIGA o acesso até a pessoa conferir;
 *  - captcha → para (o sistema não resolve captcha);
 *  - falha de rede/tempo → tenta de novo com espera crescente; o acesso nunca sai da agenda por falha passageira.
 */
export const STUCK_AFTER_MS = 10 * 60_000;
/** Teto de tempo de uma fatia do lote do eproc. */
const EPROC_SLICE_MS = 20 * 60_000;
/** Intervalo entre execuções enquanto há retrocarga de documentos do PJe. */
const PJE_BACKFILL_DELAY_MS = 10 * 60_000;

export type RobotPage = { page: Page; close: () => Promise<void>; /** Pista mascarada do proxy de saída usado, quando houver. */ proxyHint?: string };
/** Rede de saída pedida pelo trabalho: o PJe pode sair por proxy brasileiro; o eproc sai direto. */
export type RobotNetwork = { system: "pje" | "eproc"; /** Chave do tribunal (para decidir se sai pelo proxy). */ targetKey?: string; /** Tribunal com firewall rígido (TRF3): navegador headless novo e sem HTTP/2. */ strictFirewall?: boolean; /** Sai direto pelo servidor, ignorando o proxy. */ direct?: boolean };
export type PortalClientCertificate = { pfx: Buffer; passphrase: string; origins: string[] };
export type RobotDeps = {
  /** Abre uma página de navegador limpa (sem cookies) para um trabalho. */
  openPage: (certificate?: PortalClientCertificate, network?: RobotNetwork) => Promise<RobotPage>;
  now?: () => Date;
  /** Só para teste: troca o login e a leitura do painel por versões de mentira. */
  login?: typeof loginPje;
  probe?: typeof probePjePanel;
  loginEproc?: typeof loginEprocPortal;
  discoverPortfolio?: typeof discoverEprocPortfolio;
  /** Só para teste: troca a leitura de um processo do eproc. */
  syncCase?: typeof syncEprocCase;
  syncPjeAcervo?: typeof syncPjeKzAcervo;
  /** Só para teste: troca o contexto HTTP da sessão guardada (checagem sem navegador). */
  openPjeHttp?: typeof openPjeHttpSession;
  /** Leitura da lista de citações/intimações do eproc (injetável nos testes). */
  readEprocNotices?: typeof readEprocNotices;
  /** Só para teste: transporte HTTP do e-SAJ. */
  esajFetch?: typeof fetch;
  /** O worker está desligando (deploy): lotes longos param entre um processo e outro e voltam para a fila. */
  shouldStop?: () => boolean;
  /** Só para teste: prazo máximo de um trabalho (ms) e folga antes de desistir dele. */
  jobLimitMs?: number;
  jobGraceMs?: number;
};

/** Erro do Playwright quando o navegador/página foi fechado por fora (worker reiniciando), não pelo tribunal. */
const BROWSER_CLOSED = /Target page, context or browser has been closed|Browser has been closed|browser has disconnected/i;

type Claimed = { id: string };

/** Estados em que a tela espera o robô: nenhum acesso pode ficar neles sem um trabalho na fila. */
const BUSY_ACCESS = ["PENDING", "CONNECTING", "SYNCING"];
const INTERRUPTED = "O trabalho foi interrompido várias vezes.";

/** Volta para a fila (ou encerra com falha) o que ficou "rodando" tempo demais, p.ex. se o worker caiu no meio. */
export async function recoverStuckJobs(now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - STUCK_AFTER_MS);
  const requeued = await db.$executeRaw`UPDATE robot_jobs SET status = 'QUEUED', message = 'Retomado depois de uma interrupção.' WHERE status = 'RUNNING' AND started_at < ${before} AND attempts < ${MAX_ATTEMPTS}`;
  const failed = await db.$queryRaw<{ access_id: string; kind: string }[]>`UPDATE robot_jobs SET status = 'FAILED', finished_at = ${now}, message = ${INTERRUPTED} WHERE status = 'RUNNING' AND started_at < ${before} AND attempts >= ${MAX_ATTEMPTS} RETURNING access_id, kind`;
  for (const j of failed) {
    await releaseAccess(j.access_id, j.kind, INTERRUPTED, now);
    await countFailure(j.access_id, now);
  }
  return Number(requeued) + failed.length;
}

/**
 * Tira o acesso de "conectando/importando" quando o trabalho morre sem resultado do tribunal. Quem já tinha entrado e só
 * não terminou uma leitura volta a "conectado" (continua na atualização automática); o resto vira erro.
 */
async function releaseAccess(accessId: string, kind: string, message: string, now: Date) {
  const open = await db.robotJob.count({ where: { accessId, status: { in: ["QUEUED", "RUNNING"] } } });
  if (open) return;
  const access = await db.portalAccess.findUnique({ where: { id: accessId }, select: { status: true, lastLoginAt: true } });
  if (!access || !BUSY_ACCESS.includes(access.status)) return;
  const status = kind !== "LOGIN_TEST" && access.lastLoginAt ? "CONNECTED" : "ERROR";
  await db.portalAccess.update({ where: { id: accessId }, data: { status, statusMessage: message, statusAt: now } });
}

/** Falha passageira fora do fluxo normal (interrupção, prazo estourado): conta a falha e marca quando tentar de novo. */
async function countFailure(accessId: string, now: Date) {
  const a = await db.portalAccess.findUnique({ where: { id: accessId }, select: { failureCount: true } });
  if (!a) return;
  await db.portalAccess.update({ where: { id: accessId }, data: { failureCount: a.failureCount + 1, nextAttemptAt: new Date(now.getTime() + transientDelayMs(a.failureCount + 1)) } });
}

/**
 * Cancela os testes do e-SAJ esquecidos na fila (antes o robô nunca os pegava com o Box desligado). Sem isto, a primeira
 * publicação faria um login real no TJSP com o certificado de quem clicou dias atrás.
 */
export async function expireStaleEsajJobs(now: Date = new Date()): Promise<number> {
  const message = ESAJ_JOB_EXPIRED;
  const expired = await db.$queryRaw<{ access_id: string; kind: string }[]>`
    UPDATE robot_jobs j SET status = 'FAILED', finished_at = ${now}, message = ${message}
    FROM portal_accesses pa
    WHERE pa.id = j.access_id AND pa.system = ${ESAJ_SYSTEM} AND j.status = 'QUEUED' AND j.created_at < ${new Date(now.getTime() - ESAJ_JOB_TTL_MS)}
    RETURNING j.access_id, j.kind`;
  for (const j of expired) await releaseAccess(j.access_id, j.kind, message, now);
  return expired.length;
}

/** Trabalhos que rodam só com HTTP (sessão guardada), sem Chromium. O resto precisa de navegador. */
export const HTTP_JOB_KINDS = ["CHECK_UPDATES"] as const;
/** Classe de trabalho que uma faixa do worker aceita: navegador (pesado), HTTP (leve) ou qualquer um. */
export type JobClass = "browser" | "http" | "any";
const envInt = (name: string, fallback: number, min = 1, max = 100) => Math.min(max, Math.max(min, Number(process.env[name] ?? fallback) || fallback));
/** Teto de trabalhos de navegador ao mesmo tempo no MESMO tribunal (somando todos os escritórios). */
export const MAX_BROWSER_PER_TRIBUNAL = envInt("ROBOT_MAX_PER_TRIBUNAL", 2);
/** Teto de checagens HTTP ao mesmo tempo no mesmo tribunal. */
export const MAX_HTTP_PER_TRIBUNAL = envInt("ROBOT_HTTP_MAX_PER_TRIBUNAL", 6);

/**
 * Reserva o próximo trabalho da fila. Regras (SaaS com muitos escritórios):
 *  - faixa por acesso (escritório + advogado + tribunal): o mesmo acesso nunca tem dois trabalhos rodando;
 *  - teto por tribunal somando todos os escritórios (navegador e HTTP contados à parte), para não pesar no site do
 *    tribunal nem chamar a atenção do firewall;
 *  - revezamento: entre os trabalhos prontos, vem primeiro o do escritório com MENOS trabalhos rodando agora (quem tem
 *    fila grande não passa na frente de quem pediu uma coisa só); depois, o mais antigo;
 *  - `jobClass` separa faixas de navegador e de HTTP (worker com papéis diferentes).
 * A reserva é serializada por trava do banco: duas faixas nunca furam os tetos ao mesmo tempo.
 */
export async function claimNextJob(now: Date = new Date(), opts: { jobClass?: JobClass; organizationId?: string } = {}): Promise<Claimed | null> {
  const orgId = opts.organizationId ?? null;
  const loginOnly = !BOX_AVAILABLE && evolutionJudicialLoginEnabled();
  if (!BOX_AVAILABLE && !loginOnly) return null;
  await expireStaleEsajJobs(now);
  const regionalPjeKeys = PJE_TARGETS.filter(isRegionalPjeTarget).map((target) => target.key);
  const eprocKeys = EPROC_PORTAL_TARGETS.map((target) => target.key);
  const jobClass = opts.jobClass ?? "any";
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('robot-jobs:claim', 0))`;
    const rows = await tx.$queryRaw<Claimed[]>`
      UPDATE robot_jobs SET status = 'RUNNING', started_at = ${now}, attempts = attempts + 1
      WHERE id = (SELECT j.id FROM robot_jobs j JOIN portal_accesses pa ON pa.id = j.access_id
        WHERE j.status = 'QUEUED' AND j.run_after <= ${now}
          AND (${orgId}::uuid IS NULL OR j.organization_id = ${orgId}::uuid)
          AND (${jobClass}::text = 'any' OR (${jobClass}::text = 'http') = (j.kind = 'CHECK_UPDATES'))
          AND NOT EXISTS (SELECT 1 FROM robot_jobs r WHERE r.status = 'RUNNING' AND r.access_id = j.access_id)
          AND (SELECT count(*) FROM robot_jobs r JOIN portal_accesses ra ON ra.id = r.access_id
               WHERE r.status = 'RUNNING' AND ra.system = pa.system AND ra.target = pa.target AND (r.kind = 'CHECK_UPDATES') = (j.kind = 'CHECK_UPDATES'))
              < CASE WHEN j.kind = 'CHECK_UPDATES' THEN ${MAX_HTTP_PER_TRIBUNAL}::int ELSE ${MAX_BROWSER_PER_TRIBUNAL}::int END
          AND (${loginOnly} = false OR ((j.kind IN ('LOGIN_TEST','SYNC_PORTFOLIO','CHECK_UPDATES') AND j.summary ->> 'origin' = ${EVOLUTION_PJE_JOB_ORIGIN} AND pa.system = 'pje' AND pa.target IN (${Prisma.join(regionalPjeKeys)})) OR (j.kind IN ('LOGIN_TEST','SYNC_PORTFOLIO','SYNC_CASE') AND j.summary ->> 'origin' = ${EVOLUTION_EPROC_JOB_ORIGIN} AND pa.system = ${EVOLUTION_EPROC_SYSTEM} AND pa.target IN (${Prisma.join(eprocKeys)})) OR (j.kind = 'LOGIN_TEST' AND j.summary ->> 'origin' = ${EVOLUTION_ESAJ_JOB_ORIGIN} AND pa.system = ${ESAJ_SYSTEM} AND pa.target = ${ESAJ_TARGET_KEY})))
        ORDER BY (SELECT count(*) FROM robot_jobs r WHERE r.status = 'RUNNING' AND r.organization_id = j.organization_id), j.run_after, j.created_at
        FOR UPDATE OF j SKIP LOCKED LIMIT 1)
      RETURNING id`;
    return rows[0] ?? null;
  });
}

/** Códigos já usados e fila de espera por CHAVE do autenticador (a mesma chave pode estar em vários tribunais e graus). */
const usedOtpSteps = new Map<string, Set<number>>();
const otpQueue = new Map<string, Promise<void>>();
/** Tempo máximo que um login segura a vez de outro com a mesma chave. */
const OTP_HOLD_MAX_MS = 10 * 60_000;

async function withOtpKey<T>(otpSecret: string | null | undefined, accessId: string, run: (steps: Set<number>) => Promise<T>): Promise<T> {
  const key = otpSecret ? createHash("sha256").update(otpSecret.replace(/\s+/g, "").toUpperCase()).digest("hex") : `access:${accessId}`;
  const steps = usedOtpSteps.get(key) ?? new Set<number>();
  usedOtpSteps.set(key, steps);
  if (!otpSecret) return run(steps);
  const previous = otpQueue.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  const tail = previous.then(() => mine);
  otpQueue.set(key, tail);
  await previous;
  // um login pendurado não trava os demais: a vez é liberada depois do teto, mesmo sem ele terminar
  const hold = setTimeout(release, OTP_HOLD_MAX_MS);
  hold.unref?.();
  try {
    return await run(steps);
  } finally {
    clearTimeout(hold);
    release();
    if (otpQueue.get(key) === tail) otpQueue.delete(key);
  }
}

function nameWords(name: string): string[] {
  return [...new Set(name.split(/\s+/).map((w) => w.trim()).filter((w) => w.length >= 3))];
}

/** Sinal de vida de 1 em 1 min enquanto o trabalho roda: um login lento pelo proxy pode passar de STUCK_AFTER_MS numa
 * única espera, e sem isso outra faixa o daria como travado e rodaria o mesmo trabalho de novo. */
const JOB_HEARTBEAT_MS = 60_000;

/** Prazo máximo por tipo de trabalho (folgado: pelo proxy, cada etapa pode levar muitos minutos). */
const JOB_LIMIT_MS: Record<string, number> = { LOGIN_TEST: 45 * 60_000, SYNC_NOTICES: 45 * 60_000, CHECK_UPDATES: 30 * 60_000, SYNC_PORTFOLIO: 120 * 60_000, SYNC_CASE: 90 * 60_000 };
/** Folga para o trabalho encerrar sozinho depois que o navegador é fechado pelo prazo. */
const JOB_LIMIT_GRACE_MS = 60_000;
const TIMED_OUT_MESSAGE = "O trabalho passou do tempo máximo e foi encerrado.";

/** Trabalhos rodando neste processo (para devolver à fila se o worker for desligado). */
const activeJobs = new Set<string>();

/** Desligamento (deploy): devolve à fila o que este processo ainda está rodando, sem gastar tentativa. */
export async function requeueActiveJobs(now: Date = new Date()): Promise<number> {
  if (!activeJobs.size) return 0;
  const res = await db.robotJob.updateMany({ where: { id: { in: [...activeJobs] }, status: "RUNNING" }, data: { status: "QUEUED", attempts: { decrement: 1 }, runAfter: now, message: "O robô reiniciou; o trabalho volta para a fila." } });
  return res.count;
}

export async function runJob(jobId: string, deps: RobotDeps): Promise<{ status: string }> {
  const now = deps.now ?? (() => new Date());
  const beat = setInterval(() => {
    db.robotJob.updateMany({ where: { id: jobId, status: "RUNNING" }, data: { startedAt: now() } }).catch(() => undefined);
  }, JOB_HEARTBEAT_MS);
  beat.unref?.();
  activeJobs.add(jobId);
  let limit: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  try {
    const job = await db.robotJob.findUnique({ where: { id: jobId }, select: { kind: true, accessId: true } });
    let timedOut = false;
    const closers: (() => Promise<unknown>)[] = [];
    const track = async <T extends { close: () => Promise<void> }>(opened: T) => {
      closers.push(opened.close);
      if (timedOut) await opened.close().catch(() => undefined);
      return opened;
    };
    const guarded: RobotDeps = {
      ...deps,
      openPage: async (certificate, network) => track(await deps.openPage(certificate, network)),
      openPjeHttp: async (session, targetKey) => track(await (deps.openPjeHttp ?? openPjeHttpSession)(session, targetKey)),
      shouldStop: () => timedOut || Boolean(deps.shouldStop?.()),
    };
    const abandoned = new Promise<{ status: string }>((resolve, reject) => {
      limit = setTimeout(() => {
        timedOut = true;
        logger.warn("robot.job_timeout", { jobId, kind: job?.kind });
        // fechar o navegador faz as esperas do Playwright falharem e o trabalho terminar pelo caminho normal
        for (const close of closers) void close().catch(() => undefined);
        grace = setTimeout(() => {
          (async () => {
            const res = await db.robotJob.updateMany({ where: { id: jobId, status: "RUNNING" }, data: { status: "FAILED", finishedAt: now(), message: TIMED_OUT_MESSAGE } });
            if (res.count && job) {
              await releaseAccess(job.accessId, job.kind, TIMED_OUT_MESSAGE, now());
              await countFailure(job.accessId, now());
            }
            return { status: "FAILED" };
          })().then(resolve, reject);
        }, deps.jobGraceMs ?? JOB_LIMIT_GRACE_MS);
        grace.unref?.();
      }, deps.jobLimitMs ?? JOB_LIMIT_MS[job?.kind ?? ""] ?? 120 * 60_000);
      limit.unref?.();
    });
    return await Promise.race([runJobOnce(jobId, guarded, () => timedOut), abandoned]);
  } finally {
    clearTimeout(limit);
    clearTimeout(grace);
    clearInterval(beat);
    activeJobs.delete(jobId);
  }
}

async function runJobOnce(jobId: string, deps: RobotDeps, timedOut: () => boolean): Promise<{ status: string }> {
  if (!BOX_AVAILABLE && !evolutionJudicialLoginEnabled()) return { status: "SKIPPED" };
  const now = deps.now ?? (() => new Date());
  const job = await db.robotJob.findUnique({
    where: { id: jobId },
    include: { access: { include: { user: { select: { id: true, name: true } }, identity: true } } },
  });
  if (!job || job.status !== "RUNNING") return { status: "SKIPPED" };
  const savedSummary = job.summary && typeof job.summary === "object" && !Array.isArray(job.summary) ? job.summary as Record<string, unknown> : {};
  const savedEvents = Array.isArray(savedSummary.terminalEvents) ? savedSummary.terminalEvents : [];
  let terminalEvents = savedEvents.filter((event): event is { at: string; level: "INFO" | "SUCCESS" | "WARN" | "ERROR"; message: string } =>
    Boolean(event && typeof event === "object" && "at" in event && typeof event.at === "string" && "message" in event && typeof event.message === "string" && "level" in event && ["INFO", "SUCCESS", "WARN", "ERROR"].includes(String(event.level))),
  ).slice(-79);
  let jobSummary: Record<string, unknown> = { ...savedSummary };
  delete jobSummary.terminalEvents;
  const recordProgress = async (message: string, level: "INFO" | "SUCCESS" | "WARN" | "ERROR" = "INFO") => {
    terminalEvents = [...terminalEvents, { at: now().toISOString(), level, message: message.replace(/[\r\n]+/g, " ").slice(0, 240) }].slice(-80);
    jobSummary = { ...jobSummary, terminalEvents };
    try {
      await db.robotJob.update({ where: { id: job.id }, data: { summary: jobSummary as never } });
    } catch (error) {
      logger.warn("robot.terminal_log_failed", { jobId: job.id, error: sanitizeError(error) });
    }
  };
  const origin = typeof savedSummary.origin === "string" ? savedSummary.origin : undefined;
  await recordProgress(`Worker iniciou tentativa ${job.attempts} para ${job.access.target}.`);
  const accessPjeTarget = getPjeTarget(job.access.target);
  const accessEprocTarget = getEprocPortalTarget(job.access.target);
  const isEvolutionPje = origin === EVOLUTION_PJE_JOB_ORIGIN && job.access.system === "pje" && Boolean(accessPjeTarget && isRegionalPjeTarget(accessPjeTarget));
  const isEvolutionEproc = origin === EVOLUTION_EPROC_JOB_ORIGIN && job.access.system === EVOLUTION_EPROC_SYSTEM && Boolean(accessEprocTarget);
  const isEvolutionPilot = isEvolutionPje || isEvolutionEproc;
  const allowedEvolutionEprocJob = job.kind === "LOGIN_TEST" || job.kind === "SYNC_PORTFOLIO" || job.kind === "SYNC_CASE";
  const allowedEvolutionPjeJob = job.kind === "LOGIN_TEST" || job.kind === "SYNC_PORTFOLIO" || job.kind === "CHECK_UPDATES";
  const isEsaj = job.access.system === ESAJ_SYSTEM && job.access.target === ESAJ_TARGET_KEY && origin === EVOLUTION_ESAJ_JOB_ORIGIN;
  if (job.access.system === ESAJ_SYSTEM && !isEsaj) {
    await db.robotJob.update({ where: { id: job.id }, data: { status: "FAILED", message: "Trabalho do e-SAJ fora do fluxo autorizado.", finishedAt: now() } });
    return { status: "SKIPPED" };
  }
  if (!isEsaj && ((job.access.system === EVOLUTION_EPROC_SYSTEM && (!isEvolutionEproc || !allowedEvolutionEprocJob)) || (!BOX_AVAILABLE && (!isEvolutionPilot || (isEvolutionEproc ? !allowedEvolutionEprocJob : !allowedEvolutionPjeJob))))) {
    await db.robotJob.update({ where: { id: job.id }, data: { status: "FAILED", message: "Este trabalho não pertence ao piloto judicial autorizado da Evolution.", finishedAt: now() } });
    await releaseAccess(job.accessId, job.kind, "Este trabalho não pertence ao piloto judicial autorizado da Evolution.", now());
    return { status: "SKIPPED" };
  }
  const access = job.access;
  const finishJob = async (status: string, message: string, summary: object = {}) => {
    if (status !== "QUEUED") await recordProgress(`Trabalho finalizado: ${message}`, status === "DONE" ? "SUCCESS" : status === "WAITING_PERSON" ? "WARN" : "ERROR");
    jobSummary = { ...jobSummary, ...summary, terminalEvents };
    await db.robotJob.update({ where: { id: job.id }, data: { status, message: message.slice(0, 400), finishedAt: status === "QUEUED" ? null : now(), summary: jobSummary as never } });
  };

  if (isEsaj) return runEsajJob({ job, now, recordProgress, finishJob, ...(deps.esajFetch ? { fetchImpl: deps.esajFetch } : {}) });

  if (!access.enabled) {
    await finishJob("FAILED", "Este acesso está desligado.");
    await releaseAccess(access.id, job.kind, "Este acesso está desligado.", now());
    return { status: "FAILED" };
  }
  const target = isEvolutionEproc ? null : accessPjeTarget;
  const key = certKey();
  if ((!isEvolutionEproc && !target) || !key) {
    const msg = !isEvolutionEproc && !target ? "Tribunal não está mais na lista de destinos do sistema." : "O cofre não está configurado neste sistema.";
    await finishJob("FAILED", msg);
    await db.portalAccess.update({ where: { id: access.id }, data: { status: "ERROR", statusMessage: msg, statusAt: now(), nextAttemptAt: null } });
    return { status: "FAILED" };
  }

  if (job.kind === "CHECK_UPDATES") {
    if (!isEvolutionPje || !target || !isKzTarget(target.key)) {
      await finishJob("FAILED", "A checagem rápida só existe para o PJe dos TRTs.");
      return { status: "FAILED" };
    }
    return runPjeCheck({ job, access, target, deps, now, recordProgress, finishJob });
  }

  // Credencial única do advogado (PJe) quando existir; senão a cópia própria do acesso.
  const credential = effectiveCredential(access);
  let secret: PortalSecret;
  try {
    secret = JSON.parse(openBytes(credential.secretEnc, key).toString("utf8")) as PortalSecret;
  } catch {
    const msg = "Não foi possível abrir os dados guardados. Atualize o acesso ao tribunal.";
    await finishJob("FAILED", msg);
    await db.portalAccess.update({ where: { id: access.id }, data: { status: "NEEDS_ACTION", statusMessage: msg, statusAt: now() } });
    return { status: "FAILED" };
  }
  await recordProgress("Acesso protegido aberto no cofre; segredo e código não são exibidos.");
  // No eproc o autenticador é obrigatório; no PJe por certificado o SSO só pede o código quando a conta tem 2º fator.
  if (isEvolutionEproc && !secret.otpSecret) {
    const msg = "Cadastre a chave do autenticador antes de conectar ao tribunal.";
    await finishJob("FAILED", msg, { origin, code: "OTP_MISSING" });
    await db.portalAccess.update({ where: { id: access.id }, data: { status: "NEEDS_ACTION", statusMessage: msg, statusAt: now() } });
    return { status: "FAILED" };
  }

  let certMaterial: Awaited<ReturnType<typeof getCertificateMaterial>> | null = null;
  if (isEvolutionPilot) {
    if (!credential.certificateId || credential.authMethod !== "CERTIFICATE") {
      const msg = "Atualize este acesso e selecione um certificado digital.";
      await finishJob("FAILED", msg, { origin, code: "CERTIFICATE_REQUIRED" });
      await db.portalAccess.update({ where: { id: access.id }, data: { status: "NEEDS_ACTION", statusMessage: msg, statusAt: now() } });
      secret.otpSecret = null;
      return { status: "FAILED" };
    }
    const tenant = await resolveTenantContext(access.userId, access.organizationId, {});
    if (!tenant) {
      const msg = "A pessoa não tem mais acesso ativo a este escritório.";
      await finishJob("FAILED", msg, { origin, code: "CERTIFICATE_REJECTED" });
      await db.portalAccess.update({ where: { id: access.id }, data: { status: "NEEDS_ACTION", statusMessage: msg, statusAt: now() } });
      secret.otpSecret = null;
      return { status: "FAILED" };
    }
    try {
      certMaterial = await getCertificateMaterial(tenant, credential.certificateId, "portal:login", null, "portal");
      await recordProgress("Certificado digital carregado no navegador isolado desta tentativa (o tribunal ainda não o validou); dados privados ocultos.");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Não foi possível usar o certificado digital selecionado.";
      await finishJob("FAILED", msg, { origin, code: "CERTIFICATE_REJECTED" });
      await db.portalAccess.update({ where: { id: access.id }, data: { status: "NEEDS_ACTION", statusMessage: msg, statusAt: now() } });
      secret.otpSecret = null;
      return { status: "FAILED" };
    }
  }

  const names = nameWords(access.user.name);
  const portalLabel = isEvolutionEproc ? "eproc" : "PJe";
  let outcome: LoginOutcome;
  let panel: Awaited<ReturnType<typeof probePjePanel>> | null = null;
  let eprocPanel: EprocPanelObservation | null = null;
  let portfolio: (EprocPortfolioDiscovery & { imported: number; alreadyPresent: number }) | null = null;
  let portfolioFailure: string | null = null;
  let caseSync: CaseSyncSummary | null = null;
  let caseSyncFailure: string | null = null;
  let batchInterrupted = false;
  /** Lote fatiado: o restante volta para a fila e deixa a leitura de intimações passar na frente. */
  let batchSliced = false;
  let batchSessionLost = false;
  /** O Chromium caiu sem o robô estar desligando: conta como falha (com limite de tentativas), não como interrupção. */
  let batchBrowserDied = false;
  /** Rodada incompleta (ex.: lista de intimações não lida): nunca conta como sucesso. */
  let partial: string | null = null;
  let noticesRead = false;
  let usedDirect = false;
  let certUnreadable = false;
  const shouldStop = deps.shouldStop ?? (() => false);
  /** Outro tribunal da mesma credencial foi recusado enquanto este esperava a vez: não tenta o login. */
  let pausedReason: string | null = null;
  // Cada login entra na fila da chave do autenticador. Dentro da vez: confere se a credencial não foi pausada e, se for
  // recusada, pausa os irmãos ANTES de passar a vez.
  const loginTurn = (run: (steps: Set<number>) => Promise<LoginOutcome>) => withOtpKey(secret.otpSecret, access.id, async (steps): Promise<LoginOutcome> => {
    const held = await pausedMessage(access.id);
    if (held) {
      pausedReason = held;
      return { ok: false, code: "NEEDS_PERSON", message: held, retryable: false, signature: null };
    }
    const result = await run(steps);
    const reason = result.ok ? null : result.code === "ACCOUNT_BLOCKED" ? BLOCKED_PAUSE : result.code === "BAD_CREDENTIALS" || result.code === "OTP_REJECTED" ? REFUSED_PAUSE : null;
    if (reason && !(await credentialChanged(access))) await pauseSameCredential(access, reason, now());
    return result;
  });
  let pjeAcervo: KzAcervoSummary | null = null;
  let rp: RobotPage | null = null;
  try {
    // O certificado do cofre só é apresentado às origens oficiais do próprio fluxo (catálogo fixo; nunca URL informada pelo usuário).
    const origins = isEvolutionEproc ? eprocAllowedOrigins(accessEprocTarget!) : [target!.origin, PJE_SSO_ORIGIN];
    const certArg = certMaterial ? { pfx: certMaterial.pfx, passphrase: certMaterial.passphrase, origins } : undefined;
    const network: RobotNetwork = { system: isEvolutionEproc ? "eproc" : "pje", ...(target ? { targetKey: target.key } : {}), strictFirewall: !isEvolutionEproc && Boolean(target?.strictFirewall) };
    rp = await deps.openPage(certArg, network);
    if (!isEvolutionEproc && target?.strictFirewall) await recordProgress("Este tribunal tem firewall mais rígido: o navegador abre no modo compatível (sem HTTP/2).");
    if (rp.proxyHint) await recordProgress(`Saindo pelo proxy brasileiro configurado (${rp.proxyHint}) para o tribunal; o login nacional (SSO) vai direto pelo servidor.`);
    await recordProgress(`Navegador isolado pronto; iniciando o fluxo ${portalLabel}.`);
    const credentials = { document: secret.document, password: secret.password, otpSecret: secret.otpSecret, certificateAuth: isEvolutionPilot };
    // Login nacional: se a mesma credencial já entrou em outro tribunal há pouco, o navegador leva a sessão do SSO e o PJe
    // só pede a assinatura do certificado (sem repetir o autenticador). Falhou? Segue o login completo de sempre.
    const identityId = !isEvolutionEproc && isEvolutionPje ? access.identityId : null;
    let reusedSso = false;
    if (identityId) {
      try {
        const sso = await loadPjeSso(identityId, now());
        if (sso?.length) {
          await rp.page.context().addCookies(sso);
          reusedSso = true;
          await recordProgress("Reaproveitando o login nacional do PJe feito em outro tribunal (sem repetir o autenticador).");
        }
      } catch (error) {
        logger.warn("robot.pje_sso_reuse_failed", { jobId: job.id, error: sanitizeError(error) });
      }
    }
    outcome = await loginTurn((steps) => isEvolutionEproc
      ? (deps.loginEproc ?? loginEprocPortal)(rp!.page, accessEprocTarget!, credentials, { names, usedOtpSteps: steps, onProgress: recordProgress })
      : (deps.login ?? loginPje)(rp!.page, target!, credentials, { names, usedOtpSteps: steps, onProgress: recordProgress, ...(rp!.proxyHint ? { diagnoseNetwork: true, slowNetwork: true } : {}), ...(isEvolutionPje && certMaterial ? { certificateSigner: createA1Signer(certMaterial.pfx, certMaterial.passphrase) } : {}) }));
    // O portal não abriu pelo proxy (antes de qualquer credencial ir ao tribunal): tenta uma vez direto pelo servidor.
    // Alguns TRTs aceitam o servidor e recusam certos IPs de proxy; outros (firewall rígido) só abrem pelo proxy.
    if (!isEvolutionEproc && !outcome.ok && outcome.code === "NETWORK" && outcome.atOpen && rp.proxyHint && !target?.strictFirewall) {
      await recordProgress("A saída pelo proxy não abriu o portal; tentando uma vez direto pelo servidor (nada foi enviado ao tribunal ainda).", "WARN");
      await rp.close().catch(() => undefined);
      rp = await deps.openPage(certArg, { ...network, direct: true });
      if (reusedSso && identityId) {
        const sso = await loadPjeSso(identityId, now()).catch(() => null);
        if (sso?.length) await rp.page.context().addCookies(sso).catch(() => undefined);
      }
      await recordProgress("Navegador isolado reaberto, saindo direto pelo servidor (sem proxy).");
      outcome = await loginTurn((steps) => (deps.login ?? loginPje)(rp!.page, target!, credentials, { names, usedOtpSteps: steps, onProgress: recordProgress, ...(isEvolutionPje && certMaterial ? { certificateSigner: createA1Signer(certMaterial.pfx, certMaterial.passphrase) } : {}) }));
      usedDirect = true;
      // A rota normal é o proxy: o portal recusar o servidor no plano B não é motivo para parar o acesso de vez.
      if (!outcome.ok && outcome.atOpen) outcome = { ...outcome, code: "NETWORK", retryable: true, message: "Nem o proxy nem a saída direta abriram o portal agora. O sistema tentará de novo." };
    }
    if (identityId) {
      const page = rp.page;
      if (outcome.ok) await Promise.resolve().then(() => savePjeSso(identityId, page.context(), now())).catch((error) => logger.warn("robot.pje_sso_save_failed", { jobId: job.id, error: sanitizeError(error) }));
      else if (reusedSso && !pausedReason) await dropPjeSso(identityId).catch(() => undefined);
    }
    if (outcome.ok && isEvolutionEproc && job.kind === "SYNC_PORTFOLIO") {
      // Caixa única: a lista "Citações/Intimações" (só a lista; nenhuma intimação é aberta) vai para a Central Judicial.
      // Vem primeiro, ainda no painel: a leitura do acervo navega para outra tela.
      try {
        const screen: string[] = [];
        const list = await (deps.readEprocNotices ?? readEprocNotices)(rp.page, accessEprocTarget!, (line) => screen.push(line));
        for (const line of screen) await recordProgress(`Diagnóstico das intimações: ${line}.`);
        const owner = list?.recognized ? await resolveTenantContext(access.userId, access.organizationId, {}) : null;
        if (!list) partial = "lista de citações/intimações não encontrada no painel deste tribunal; nada foi aberto";
        else if (!list.recognized) partial = "a lista de citações/intimações abriu, mas a tabela não foi reconhecida; nada foi registrado";
        else if (!owner) partial = "a pessoa dona deste acesso não tem mais acesso ao escritório; as intimações não foram registradas";
        else {
          const created = await inboxEprocNotices({ ctx: owner, target: access.target, courtCode: accessEprocTarget!.courtCode, rows: list.rows });
          await recordProgress(`Citações/intimações: ${list.rows.length} na lista${list.truncated ? " (parcial)" : ""}, ${created} nova(s) em Publicações. Nenhuma foi aberta.`, list.truncated ? "WARN" : "SUCCESS");
          if (list.truncated) partial = "a lista de citações/intimações é maior do que o robô conseguiu ler";
          else noticesRead = true;
        }
      } catch (error) {
        logger.warn("robot.eproc_notices_failed", { jobId, error: sanitizeError(error) });
        partial = "não foi possível ler ou registrar as citações/intimações nesta rodada";
      }
      if (partial) await recordProgress(`Atenção: ${partial}.`, "WARN");
    }
    if (outcome.ok && isEvolutionEproc && job.kind === "SYNC_PORTFOLIO") {
      try {
      const discovery = await (deps.discoverPortfolio ?? discoverEprocPortfolio)(rp.page, accessEprocTarget!, { onProgress: recordProgress });
      const uniqueDiscovered = [...new Set(discovery.numbers)];
      const numbers = uniqueDiscovered.filter(isValidCnj).slice(0, 5_000);
      const coverageComplete = discovery.complete && numbers.length === uniqueDiscovered.length;
      let imported = 0;
      let alreadyPresent = 0;
      let removed = 0;
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan-processes:${access.organizationId}`}, 0))`;
        // Casa pelo NÚMERO CNJ (só dígitos): processos vindos de backup/Astrea com outra máscara não são duplicados.
        const wantedDigits = numbers.map((number) => number.replace(/\D/g, ""));
        const existing = await tx.$queryRaw<{ id: string; digits: string; court: string | null; court_system: string | null }[]>`
          SELECT id, regexp_replace(number, '\\D', '', 'g') AS digits, court, court_system FROM cases
          WHERE organization_id = ${access.organizationId}::uuid AND deleted_at IS NULL AND number IS NOT NULL
            AND regexp_replace(number, '\\D', '', 'g') = ANY(${wantedDigits}::text[])`;
        const existingDigits = new Set(existing.map((row) => row.digits));
        alreadyPresent = existingDigits.size;
        // Processos que já existiam passam a fazer parte do acervo eproc: marca de origem (idempotente) e, se vazios, tribunal/sistema.
        for (const row of existing) {
          const display = numbers.find((number) => number.replace(/\D/g, "") === row.digits)!;
          if (!row.court || !row.court_system) {
            await tx.case.update({ where: { id: row.id }, data: { ...(row.court ? {} : { court: accessEprocTarget!.courtCode }), ...(row.court_system ? {} : { courtSystem: "eproc" }) } });
          }
          await tx.caseEvent.createMany({ data: [{
            organizationId: access.organizationId,
            caseId: row.id,
            source: "IMPORTED",
            kind: "COURT_PORTFOLIO_LINK",
            title: `Processo encontrado no acervo ${accessEprocTarget!.courtCode}/eproc`,
            description: "O processo já existia no LegalOS e foi vinculado ao acervo do portal autenticado pelo número CNJ. Nenhum dado do escritório foi alterado.",
            externalKey: `eproc-portfolio:${access.target}:${display}`,
            createdById: access.userId,
          }], skipDuplicates: true });
        }
        // Processo que o escritório excluiu não volta a ser cadastrado pela varredura do acervo.
        const removedDigits = new Set((await tx.$queryRaw<{ digits: string }[]>`
          SELECT DISTINCT regexp_replace(number, '\\D', '', 'g') AS digits FROM cases
          WHERE organization_id = ${access.organizationId}::uuid AND deleted_at IS NOT NULL AND number IS NOT NULL
            AND regexp_replace(number, '\\D', '', 'g') = ANY(${wantedDigits}::text[])`).map((row) => row.digits).filter((d) => !existingDigits.has(d)));
        removed = removedDigits.size;
        const newNumbers = numbers.filter((number) => !existingDigits.has(number.replace(/\D/g, "")) && !removedDigits.has(number.replace(/\D/g, "")));
        const [subscription, currentCount] = await Promise.all([
          tx.subscription.findUnique({ where: { organizationId: access.organizationId }, select: { plan: { select: { name: true, maxProcesses: true } } } }),
          tx.case.count({ where: { organizationId: access.organizationId, deletedAt: null } }),
        ]);
        const processLimit = subscription?.plan.maxProcesses;
        if (processLimit != null && currentCount + newNumbers.length > processLimit) {
          throw new ConflictError(`A importação encontrou ${newNumbers.length} processos novos, mas o plano permite até ${processLimit.toLocaleString("pt-BR")} processos ou casos. Atualize o plano ou importe um lote menor.`);
        }
        for (const number of newNumbers) {
          const created = await tx.case.create({ data: {
            organizationId: access.organizationId,
            number,
            nature: "JUDICIAL",
            title: `Processo ${number}`,
            court: accessEprocTarget!.courtCode,
            courtSystem: "eproc",
            status: "ACTIVE",
            confidential: false,
            createdById: access.userId,
          }, select: { id: true } });
          await tx.caseMember.create({ data: { organizationId: access.organizationId, caseId: created.id, userId: access.userId, role: "RESPONSIBLE" } });
          await tx.caseEvent.create({ data: {
            organizationId: access.organizationId,
            caseId: created.id,
            source: "IMPORTED",
            kind: "COURT_PORTFOLIO_IMPORT",
            title: `Processo localizado no acervo ${accessEprocTarget!.courtCode}/eproc`,
            description: "Cadastro criado a partir da relação de processos do portal autenticado. Cliente e partes precisam ser vinculados pelo escritório.",
            externalKey: `eproc-portfolio:${access.target}:${number}`,
            createdById: access.userId,
          } });
          imported += 1;
        }
      }, { timeout: 120_000 });
      portfolio = { ...discovery, complete: coverageComplete, message: coverageComplete ? discovery.message : discovery.message ?? "Alguns números foram descartados por validação ou pelo limite de segurança.", imported, alreadyPresent };
      if (!coverageComplete) await recordProgress(`Acervo parcial: ${portfolio.message}`, "WARN");
      await recordProgress(`Acervo lido: ${imported} processo(s) novo(s), ${alreadyPresent} já existente(s)${removed ? `, ${removed} excluído(s) no escritório (não recadastrados)` : ""}; lista ${coverageComplete ? "completa" : "parcial"}.`, coverageComplete ? "SUCCESS" : "WARN");
      } catch (error) {
        portfolioFailure = error instanceof Error ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240) : "Não foi possível concluir a importação do acervo.";
        logger.warn("robot.eproc_portfolio_sync_failed", { jobId, error: sanitizeError(error) });
        await recordProgress(`Importação interrompida: ${portfolioFailure}. O login do tribunal continua validado.`, "ERROR");
      }
    }
    if (outcome.ok && isEvolutionEproc && job.kind === "SYNC_CASE" && savedSummary.batch === true) {
      // "Sincronizar todos": um login, vários processos na mesma sessão. Se a sessão cair, refaz o login uma vez.
      const ids = Array.isArray(savedSummary.caseIds) ? savedSummary.caseIds.filter((id): id is string => typeof id === "string") : [];
      const done = new Set(Array.isArray(savedSummary.batchDone) ? (savedSummary.batchDone as unknown[]).filter((id): id is string => typeof id === "string") : []);
      const requestedBy = typeof savedSummary.requestedBy === "string" ? savedSummary.requestedBy : access.userId;
      const requester = (await resolveTenantContext(requestedBy, access.organizationId, {})) ?? (await resolveTenantContext(access.userId, access.organizationId, {}));
      // o lote pode rodar em várias fatias: os contadores continuam de onde pararam
      const saved = (savedSummary.batchTotals && typeof savedSummary.batchTotals === "object" ? savedSummary.batchTotals : {}) as Partial<Record<"complete" | "partial" | "failed" | "absent" | "events" | "documents", number>>;
      const totals = { total: ids.length, done: done.size, complete: saved.complete ?? 0, partial: saved.partial ?? 0, failed: saved.failed ?? 0, absent: saved.absent ?? 0, events: saved.events ?? 0, documents: saved.documents ?? 0 };
      const sliceSize = Math.max(1, Number(process.env.EPROC_BATCH_SLICE ?? 25) || 25);
      const sliceStarted = Date.now();
      let handled = 0;
      let firstFailure = "";
      // resultado por processo: o painel de vinculação mostra o motivo de cada falha
      const batchResults: Record<string, { ok: boolean; message: string; at: string }> = savedSummary.batchResults && typeof savedSummary.batchResults === "object" && !Array.isArray(savedSummary.batchResults) ? { ...(savedSummary.batchResults as Record<string, { ok: boolean; message: string; at: string }>) } : {};
      let relogins = 0;
      if (!requester) caseSyncFailure = "A pessoa que pediu a sincronização não tem mais acesso a este escritório.";
      for (const caseId of ids) {
        if (!requester || done.has(caseId)) continue;
        if (shouldStop()) { batchInterrupted = true; break; }
        if (handled >= sliceSize || Date.now() - sliceStarted > EPROC_SLICE_MS) { batchSliced = true; break; }
        handled += 1;
        let result: CaseSyncSummary | null = null;
        try {
          result = await (deps.syncCase ?? syncEprocCase)({ page: rp.page, target: accessEprocTarget!, ctx: requester, caseId, jobId: job.id, onProgress: async () => undefined, maxRounds: 1 });
          // Navegador fechado no meio (ex.: o worker reiniciou num deploy): o processo não é culpa dele. Para aqui e o
          // lote volta para a fila, retomando deste processo.
          // Sem desligamento em curso, foi o navegador que caiu (talvez por causa deste processo): vira falha dele.
          if (result.status === "failed" && BROWSER_CLOSED.test(result.message)) {
            if (shouldStop()) batchInterrupted = true;
            else {
              batchBrowserDied = true;
              done.add(caseId);
              totals.done = done.size;
              totals.failed += 1;
              batchResults[caseId] = { ok: false, message: "O navegador do robô caiu ao ler este processo.", at: now().toISOString() };
              jobSummary = { ...jobSummary, batchDone: [...done], batchTotals: totals, batchResults };
            }
            break;
          }
          if (result.status === "failed" && /caixa de pesquisa|login|sess[aã]o/i.test(result.message) && relogins < 2) {
            relogins += 1;
            await recordProgress("A sessão do eproc parece ter expirado; fazendo login de novo com o cofre.", "WARN");
            const page = rp.page;
            const again = await loginTurn((steps) => (deps.loginEproc ?? loginEprocPortal)(page, accessEprocTarget!, credentials, { names, usedOtpSteps: steps, onProgress: recordProgress }));
            if (!again.ok) { outcome = again; break; }
            result = await (deps.syncCase ?? syncEprocCase)({ page: rp.page, target: accessEprocTarget!, ctx: requester, caseId, jobId: job.id, onProgress: async () => undefined, maxRounds: 1 });
          }
          if (result.status === "failed" && /caixa de pesquisa|login|sess[aã]o/i.test(result.message)) {
            // Sem sessão, os próximos falhariam todos: para aqui e não marca nada como feito.
            batchSessionLost = true;
            batchResults[caseId] = { ok: false, message: result.message.slice(0, 240), at: now().toISOString() };
            jobSummary = { ...jobSummary, batchResults };
            break;
          }
        } catch (error) {
          if (BROWSER_CLOSED.test(error instanceof Error ? error.message : String(error))) {
            if (shouldStop()) batchInterrupted = true;
            else {
              batchBrowserDied = true;
              done.add(caseId);
              totals.done = done.size;
              totals.failed += 1;
              batchResults[caseId] = { ok: false, message: "O navegador do robô caiu ao ler este processo.", at: now().toISOString() };
              jobSummary = { ...jobSummary, batchDone: [...done], batchTotals: totals, batchResults };
            }
            break;
          }
          logger.warn("robot.eproc_batch_case_failed", { jobId, error: sanitizeError(error) });
          batchResults[caseId] = { ok: false, message: (error instanceof Error ? error.message : "falhou").replace(/[\r\n]+/g, " ").slice(0, 240), at: now().toISOString() };
          result = null;
        }
        if (result) batchResults[caseId] = { ok: result.status !== "failed", message: result.message.slice(0, 240), at: now().toISOString() };
        done.add(caseId);
        totals.done = done.size;
        // "não encontrado" num grau onde o processo não precisa estar (ex.: sem recurso) não é falha
        const absent = Boolean(result && result.status === "failed" && isExpectedAbsence(accessEprocTarget!.degree, result.processNumber, result.message));
        if (!absent && (!result || result.status === "failed")) firstFailure ||= batchResults[caseId]?.message ?? "";
        if (absent) totals.absent += 1;
        else if (!result || result.status === "failed") totals.failed += 1;
        else { totals[result.status] += 1; totals.events += result.insertedEvents; totals.documents += result.transferredDocuments; }
        await recordProgress(`[${totals.done}/${totals.total}] ${result?.processNumber ?? caseId}: ${result ? result.message : "falhou"}`, !absent && (!result || result.status === "failed") ? "WARN" : "SUCCESS");
        // Ponto de retomada + "batimento" (evita que o trabalho seja tratado como travado durante lotes longos).
        jobSummary = { ...jobSummary, batchDone: [...done], batchTotals: totals, batchResults };
        await db.robotJob.update({ where: { id: job.id }, data: { startedAt: now(), message: `Sincronizando: ${totals.done}/${totals.total} processo(s).`, summary: { ...jobSummary, terminalEvents } as never } }).catch(() => undefined);
      }
      if (batchBrowserDied) caseSyncFailure = `o navegador do robô caiu em ${totals.done}/${totals.total} processo(s)`;
      else if (batchSessionLost) caseSyncFailure = `a sessão do eproc caiu em ${totals.done}/${totals.total} processo(s); os demais não foram marcados como feitos`;
      else if (!batchSliced && !batchInterrupted && totals.failed > 0 && totals.failed + totals.absent === totals.done) caseSyncFailure = `nenhum dos ${totals.done} processo(s) pôde ser lido${firstFailure ? ` (${firstFailure.slice(0, 160)})` : ""}`;
      caseSync = {
        caseId: "", processNumber: null, status: totals.failed === 0 && totals.partial === 0 ? "complete" : "partial",
        events: totals.events, insertedEvents: totals.events, documents: totals.documents, transferredDocuments: totals.documents,
        failedDocuments: 0, pendingDocuments: 0, courtSyncId: null,
        message: batchInterrupted
          ? `Lote pausado em ${totals.done}/${totals.total} processo(s) porque o robô reiniciou; ele volta para a fila e continua deste ponto.`
          : batchSliced ? `Sincronizando em partes: ${totals.done}/${totals.total} processo(s); o restante continua em instantes.`
          : `Lote concluído: ${totals.done}/${totals.total} processo(s) — ${totals.complete} completo(s), ${totals.partial} parcial(is), ${totals.failed} com falha${totals.absent ? `, ${totals.absent} que não estão neste grau` : ""}; ${totals.events} evento(s) novo(s) e ${totals.documents} documento(s) salvos. Rode de novo para continuar a retrocarga de anexos.`,
      };
    } else if (outcome.ok && isEvolutionEproc && job.kind === "SYNC_CASE") {
      try {
        const caseId = typeof savedSummary.caseId === "string" ? savedSummary.caseId : null;
        const requestedBy = typeof savedSummary.requestedBy === "string" ? savedSummary.requestedBy : access.userId;
        // Os resultados entram em nome de quem pediu (permissões e sigilo dessa pessoa); o login usa o acesso do cofre.
        const requester = caseId ? (await resolveTenantContext(requestedBy, access.organizationId, {})) ?? (await resolveTenantContext(access.userId, access.organizationId, {})) : null;
        if (!caseId || !requester) throw new Error("Processo ou pessoa solicitante indisponível para esta sincronização.");
        caseSync = await (deps.syncCase ?? syncEprocCase)({ page: rp.page, target: accessEprocTarget!, ctx: requester, caseId, jobId: job.id, onProgress: recordProgress });
        if (caseSync.status === "failed" && !isExpectedAbsence(accessEprocTarget!.degree, caseSync.processNumber, caseSync.message)) caseSyncFailure = caseSync.message;
      } catch (error) {
        caseSyncFailure = error instanceof Error ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240) : "Não foi possível sincronizar o processo.";
        logger.warn("robot.eproc_case_sync_failed", { jobId, error: sanitizeError(error) });
        await recordProgress(`Sincronização do processo interrompida: ${caseSyncFailure}. O login do tribunal continua validado.`, "ERROR");
      }
    }
    if (outcome.ok && isEvolutionEproc && job.kind === "LOGIN_TEST") {
      try { eprocPanel = await observeEprocPanel(rp.page, accessEprocTarget!); }
      catch (error) {
        logger.warn("robot.eproc_panel_probe_failed", { jobId, error: sanitizeError(error) });
        await recordProgress("Login confirmado; a leitura do painel falhou sem alterar o acesso ao tribunal.", "WARN");
      }
      if (eprocPanel) {
        const labels = eprocPanel.sections.map(({ label, count }) => count === null ? label : `${label}: ${count}`);
        await recordProgress(labels.length
          ? `Leitura segura do painel concluída: ${labels.length} listas identificadas (${[...new Set(labels)].join(", ")}). Nenhum processo ou comunicação foi aberto.`
          : "Login confirmado; o painel foi lido sem interagir com itens. Ainda não identifiquei as listas de processos ou comunicações nesta tela.", labels.length ? "SUCCESS" : "WARN");
      }
    }
    if (outcome.ok && isEvolutionEproc && access.target === "tjmg-1g" && key) {
      const reports = [];
      for (const label of TJMG_REPORT_LABELS) {
        try {
          const href = await getTjmgReportLink(rp.page, label);
          const result = href ? await readTjmgReport(rp.page, href) : null;
          if (!result?.recognized) {
            await recordProgress(`${label}: relatório indisponível ou tabela não identificada.`, "WARN");
            continue;
          }
          reports.push({ label, rows: result.rows, truncated: result.truncated });
          await recordProgress(`${label}: ${result.rows.length} registros lidos na página do relatório.`, "SUCCESS");
        } catch {
          await recordProgress(`${label}: não foi possível ler o relatório nesta tentativa.`, "WARN");
        }
      }
      if (reports.length) jobSummary.eprocReportsEnc = encryptSecret(JSON.stringify(reports), key);
    }
    if (outcome.ok && isEvolutionPje && job.kind === "SYNC_PORTFOLIO" && target) {
      try {
        if (!isKzTarget(target.key)) throw new Error(`a importação do acervo ainda não está disponível para ${target.label} (PJe versão 1.x); por enquanto só os TRTs`);
        const owner = await resolveTenantContext(access.userId, access.organizationId, {});
        if (!owner) throw new Error("a pessoa dona deste acesso não tem mais acesso ao escritório");
        pjeAcervo = await (deps.syncPjeAcervo ?? syncPjeKzAcervo)({
          page: rp.page, target, access, ctx: owner, jobId: job.id, onProgress: recordProgress, slowNetwork: Boolean(rp.proxyHint), names,
          fallbackPainelUserId: (await db.portalSession.findUnique({ where: { accessId: access.id }, select: { painelUserId: true } }))?.painelUserId,
          heartbeat: async () => { await db.robotJob.update({ where: { id: job.id }, data: { startedAt: now() } }).catch(() => undefined); },
        });
        noticesRead = pjeAcervo.noticesComplete === true;
        partial = pjePartial(pjeAcervo);
        await recordProgress(pjeAcervo.message, partial ? "WARN" : "SUCCESS");
        try {
          if (!(await credentialChanged(access))) await savePjeSession({ accessId: access.id, organizationId: access.organizationId, context: rp.page.context(), target, painelUserId: pjeAcervo.painelUserId, loggedIn: true, direct: usedDirect, now: now() });
          await recordProgress("Sessão do PJe guardada no cofre: as próximas checagens rodam sem abrir navegador.");
        } catch (error) {
          logger.warn("robot.pje_session_save_failed", { jobId, error: sanitizeError(error) });
        }
      } catch (error) {
        portfolioFailure = error instanceof Error ? error.message.replace(/[\r\n]+/g, " ").slice(0, 240) : "Não foi possível concluir a importação do acervo.";
        logger.warn("robot.pje_acervo_sync_failed", { jobId, error: sanitizeError(error) });
        await recordProgress(`Importação interrompida: ${portfolioFailure}. O login do tribunal continua validado.`, "ERROR");
      }
    }
    if (outcome.ok && job.kind === "SYNC_NOTICES" && target) panel = await (deps.probe ?? probePjePanel)(rp.page, target, names);
  } catch (e) {
    logger.error("robot.job_crashed", { jobId, error: sanitizeError(e) });
    const config = e instanceof Error && e.message.startsWith("ROBOT_PJE_PROXY") ? e.message : null;
    // A1 que não abre (senha do certificado ou arquivo): acontece ao preparar o navegador ou ao assinar, e repetir não resolve.
    certUnreadable = e instanceof CertificateOpenError || (e instanceof ValidationError && /certificado/i.test(e.message));
    outcome = certUnreadable ? { ok: false, code: "CERTIFICATE_REJECTED", message: (e as Error).message, retryable: false, signature: null } : { ok: false, code: "NETWORK", message: config ?? "O navegador do robô falhou durante o teste.", retryable: true, signature: null, detail: String(sanitizeError(e)).slice(0, 240) };
  } finally {
    await rp?.close().catch(() => undefined);
    await recordProgress("Navegador isolado encerrado; dados temporários removidos.");
    certMaterial?.pfx.fill(0);
    secret.password = "";
    secret.otpSecret = null;
  }

  if (pausedReason && !outcome.ok) {
    await finishJob("FAILED", pausedReason, { code: "PAUSED" });
    return { status: "FAILED" };
  }
  if (timedOut()) {
    outcome = { ok: false, code: "TIMEOUT", message: TIMED_OUT_MESSAGE, retryable: true, signature: null };
    batchInterrupted = false;
    batchSliced = false;
  }
  const everConnected = Boolean(access.lastLoginAt) || outcome.ok;
  const failedCollection = portfolioFailure
    ? `Login validado; a importação do acervo falhou: ${portfolioFailure}`
    : caseSyncFailure
      ? `Login validado; a sincronização do processo falhou: ${caseSyncFailure}`
      : partial ? `Login validado, mas a rodada ficou parcial: ${partial}.` : null;
  // Falha de um processo só (pedido manual) não é falha do acesso.
  const collectionCounts = Boolean(portfolioFailure || partial || (caseSyncFailure && savedSummary.batch === true));
  let m: Mapped = !outcome.ok
    ? mapOutcome(outcome, job.attempts, portalLabel, { everConnected })
    : failedCollection
      ? (batchSessionLost || batchBrowserDied) && job.attempts < MAX_ATTEMPTS
        ? { accessStatus: "CONNECTED" as const, jobStatus: "QUEUED" as const, message: failedCollection, retry: true, transient: true }
        : { accessStatus: "CONNECTED" as const, jobStatus: "FAILED" as const, message: failedCollection, transient: collectionCounts }
      : caseSync
        ? { accessStatus: "CONNECTED" as const, jobStatus: "DONE" as const, message: caseSync.message }
        : pjeAcervo
          ? { accessStatus: "CONNECTED" as const, jobStatus: "DONE" as const, message: pjeAcervo.message }
          : portfolio
            ? { accessStatus: "CONNECTED" as const, jobStatus: "DONE" as const, message: `Acervo ${portfolio.complete ? "completo" : "parcial"}: ${portfolio.numbers.length} processo(s) no eproc; ${portfolio.imported} novo(s) criado(s), ${portfolio.alreadyPresent} já cadastrado(s).` }
            : mapOutcome(outcome, job.attempts, portalLabel);
  if (isEvolutionEproc && !certUnreadable && !outcome.ok && outcome.code === "CERTIFICATE_REJECTED") {
    const certRetry = eprocCertificateRetry({ attempts: job.attempts, lastLoginAt: access.lastLoginAt, now: now() });
    const lastOk = access.lastLoginAt?.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
    if (certRetry) {
      m = { accessStatus: "CONNECTED", jobStatus: "QUEUED", retry: true, transient: true, retryInMs: certRetry.retryInMs, message: `O ${accessEprocTarget!.courtCode} recusou o certificado nesta tentativa, mas o mesmo certificado entrou em ${lastOk}. Costuma ser instabilidade do tribunal; nova tentativa automática em ${Math.round(certRetry.retryInMs / 60_000)} min.` };
    } else if (lastOk && job.attempts > 1) {
      m = { ...m, message: `${outcome.message} O robô tentou ${job.attempts} vezes nas últimas horas (último login com sucesso: ${lastOk}). Use "Testar de novo" depois de conferir.` };
    }
  }
  await recordProgress(outcome.ok ? "Resultado: acesso confirmado pelo tribunal." : `Resultado: ${outcome.message}`, outcome.ok ? "SUCCESS" : "ERROR");
  // Evidência real do acesso (login): é isto — e não o cadastro do acesso — que sustenta o estado "conectado" na Central de Conexões.
  try {
    await recordEvidence({
      organizationId: access.organizationId,
      source: { kind: "PORTAL", id: access.id },
      connectorKey: isEvolutionEproc ? "eproc-portal" : "pje-portal",
      courtCode: accessEprocTarget?.courtCode ?? access.target,
      operation: "validateCredentials",
      accessMethod: "PORTAL_ROBOT",
      environment: deps.login ? "SIMULATED" : "PRODUCTION",
      outcome: outcome.ok ? "PASSED" : "FAILED",
      reasonCode: outcome.ok ? null : failureCodeForLogin(outcome.code),
      summary: outcome.ok ? "O login no portal funcionou." : outcome.message.slice(0, 200),
      details: { job: job.kind, attempt: job.attempts, ...(!outcome.ok && outcome.detail ? { cause: outcome.detail } : {}) },
    });
  } catch (e) {
    logger.error("robot.evidence_failed", { jobId, error: sanitizeError(e) });
  }
  const collected = outcome.ok && !failedCollection && !batchInterrupted && !batchSliced;
  const failureCount = m.transient ? access.failureCount + 1 : access.failureCount;
  const pjeProgress = pjeAcervo?.status === "partial" && noticesRead;
  const waitMs = retryWaitMs(m, failureCount, pjeProgress ? PARTIAL_MAX_WAIT_MS : Infinity);
  // Espera longa: diz a hora em vez de "em instantes" (a tela mostra que está aguardando, não testando).
  if (m.retry && waitMs > 5 * 60_000) m = { ...m, message: m.message.replace("em instantes", `a partir de ${new Date(now().getTime() + waitMs).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}`) };
  // Acervo do eproc incompleto não vale como sincronização em dia; volta no intervalo normal (sem contar como falha).
  const acervoIncomplete = Boolean(portfolio && !portfolio.complete);
  // Credencial trocada durante o trabalho: o resultado é da antiga e não pode sobrescrever o que a pessoa acabou de salvar.
  const superseded = await credentialChanged(access);
  const summary = { ...jobSummary, ...(isEvolutionPilot ? { origin: isEvolutionEproc ? EVOLUTION_EPROC_JOB_ORIGIN : EVOLUTION_PJE_JOB_ORIGIN } : {}), terminalEvents, code: !outcome.ok ? outcome.code : portfolioFailure ? "PORTFOLIO_IMPORT_FAILED" : caseSyncFailure ? "CASE_SYNC_FAILED" : partial ? "PARTIAL" : "OK", ...(caseSync ? { caseSync } : {}), ...(portfolioFailure ? { portfolioFailure } : {}), ...(!outcome.ok && outcome.detail ? { detail: outcome.detail } : {}), signature: outcome.signature, ...(panel ? { panel } : {}), ...(eprocPanel ? { eprocPanel } : {}), ...(pjeAcervo ? { pjeAcervo } : {}), ...(portfolio ? { portfolio: { pagesRead: portfolio.pagesRead, processCount: portfolio.numbers.length, imported: portfolio.imported, alreadyPresent: portfolio.alreadyPresent, complete: portfolio.complete, message: portfolio.message } } : {}) };
  if (batchInterrupted) {
    // Interrupção do próprio LegalOS (deploy/reinício), não do tribunal: não conta como tentativa e retoma do ponto salvo.
    await recordProgress("Lote pausado porque o robô reiniciou; ele volta para a fila e continua do processo em que parou.", "WARN");
    summary.terminalEvents = terminalEvents;
    await db.robotJob.update({ where: { id: job.id }, data: { status: "QUEUED", attempts: { decrement: 1 }, runAfter: new Date(now().getTime() + 2 * 60_000), message: (caseSync?.message ?? "Lote pausado; continua em instantes.").slice(0, 400), summary: summary as never } });
  } else if (batchSliced && outcome.ok && !batchSessionLost) {
    // Próxima fatia: volta para a fila sem gastar tentativa; a leitura de intimações agendada passa na frente.
    await db.robotJob.update({ where: { id: job.id }, data: { status: "QUEUED", attempts: { decrement: 1 }, runAfter: new Date(now().getTime() + 60_000), message: m.message.slice(0, 400), summary: summary as never } });
  } else if (m.retry) {
    await recordProgress(`Tentativa encerrada: ${outcome.ok ? m.message : outcome.message}. O robô tentará novamente depois da espera de segurança.`, "WARN");
    summary.terminalEvents = terminalEvents;
    await db.robotJob.update({ where: { id: job.id }, data: { status: "QUEUED", runAfter: new Date(now().getTime() + waitMs), message: m.message.slice(0, 400), summary: summary as never } });
  } else {
    await finishJob(m.jobStatus, m.message, summary);
  }
  if (!superseded) await db.portalAccess.update({
    where: { id: access.id },
    data: {
      status: m.accessStatus,
      statusMessage: (failedCollection || batchSliced
        ? m.message
        : job.kind === "SYNC_PORTFOLIO" && outcome.ok && pjeAcervo
        ? `Sincronizado em ${now().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}: ${pjeAcervo.total} processo(s); ${pjeAcervo.newEvents} movimentação(ões) e ${pjeAcervo.newDocuments} documento(s) novos.`
        : job.kind === "SYNC_PORTFOLIO" && outcome.ok && portfolio
        ? `Acervo ${portfolio.complete ? "importado" : "importado parcialmente"}: ${portfolio.imported} novo(s), ${portfolio.alreadyPresent} já cadastrado(s).`
        : job.kind === "SYNC_CASE" && outcome.ok
          ? "Conectado. Última sincronização de processo concluída pelo robô."
          : m.message).slice(0, 400),
      statusAt: now(),
      ...(outcome.ok ? { lastLoginAt: now() } : {}),
      ...(collected && !acervoIncomplete && ["SYNC_NOTICES", "SYNC_PORTFOLIO", "SYNC_CASE"].includes(job.kind) ? { lastSyncAt: now() } : {}),
      ...(noticesRead ? { lastNoticesAt: now() } : {}),
      // Falha passageira conta e agenda a próxima; sucesso completo zera; recusa definitiva sai da espera.
      // Sucesso em processos (SYNC_CASE) não apaga a falha da leitura de intimações, que ainda espera nova tentativa.
      ...(m.transient ? { failureCount, nextAttemptAt: new Date(now().getTime() + waitMs) }
        : collected && job.kind !== "SYNC_CASE" ? { failureCount: 0, nextAttemptAt: acervoIncomplete && EPROC_CHECK_INTERVAL_MS ? new Date(now().getTime() + EPROC_CHECK_INTERVAL_MS) : null }
        : !outcome.ok ? { nextAttemptAt: null } : {}),
      ...(m.disable ? { enabled: false } : {}),
    },
  });
  if (outcome.ok && !superseded) await resumeSameCredential(access, now());
  // Rodada em que nada avançou não agenda continuação: quem tenta de novo é o agendador, com espera.
  if (pjeAcervo && (!partial || pjeAcervo.casesSynced > 0) && (pjeAcervo.casesLeft > 0 || pjeAcervo.pendingDocuments > 0)) {
    // Retrocarga em andamento: agenda a continuação (uma por vez por acesso).
    const open = await db.robotJob.findFirst({ where: { accessId: access.id, kind: "SYNC_PORTFOLIO", status: { in: ["QUEUED", "RUNNING"] }, id: { not: job.id } }, select: { id: true } });
    if (!open) {
      await db.robotJob.create({ data: { organizationId: access.organizationId, accessId: access.id, kind: "SYNC_PORTFOLIO", runAfter: new Date(now().getTime() + Math.max(PJE_BACKFILL_DELAY_MS, waitMs)), summary: { origin: EVOLUTION_PJE_JOB_ORIGIN, followUp: true, terminalEvents: [{ at: now().toISOString(), level: "INFO", message: "Continuação automática da sincronização (retrocarga de documentos)." }] } } });
    }
  }
  if (outcome.ok && !superseded && job.kind === "LOGIN_TEST" && !isEvolutionPilot) {
    // mesmo login aceito: testa, uma vez, os outros tribunais cadastrados junto (um de cada vez pela fila)
    const siblings = await db.portalAccess.findMany({ where: { organizationId: access.organizationId, userId: access.userId, system: access.system, enabled: true, status: "PENDING", id: { not: access.id } }, select: { id: true } });
    for (const sib of siblings) {
      const open = await db.robotJob.findFirst({ where: { accessId: sib.id, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
      if (open) continue;
      await db.robotJob.create({ data: { organizationId: access.organizationId, accessId: sib.id, kind: "LOGIN_TEST" } });
      await db.portalAccess.update({ where: { id: sib.id }, data: { status: "CONNECTING", statusMessage: "Na fila para o teste de login.", statusAt: now() } });
    }
  }
  await audit({
    action: outcome.ok ? "portal_access.login_ok" : "portal_access.login_fail",
    organizationId: access.organizationId,
    userId: access.userId,
    resourceType: "portal_access",
    resourceId: access.id,
    metadata: { system: access.system, target: access.target, kind: job.kind, code: outcome.ok ? "OK" : outcome.code },
    result: outcome.ok ? "SUCCESS" : "FAILURE",
  });
  return { status: batchInterrupted || (batchSliced && outcome.ok && !batchSessionLost) ? "QUEUED" : m.jobStatus };
}

/** Rodada parcial que avançou não espera mais que isto: as intimações não podem ficar horas sem leitura. */
const PARTIAL_MAX_WAIT_MS = 30 * 60_000;

/** Rodada do PJe que não pode contar como sucesso. */
function pjePartial(r: KzAcervoSummary): string | null {
  if (r.status && r.status !== "ok") return (r.problems?.join(" ") || "a coleta não terminou").replace(/\.$/, "");
  if (r.noticesComplete === false) return "a lista de intimações (\"Meus Expedientes\") não foi lida por inteiro";
  if (r.casesFailed > 0 && r.casesSynced === 0) return `nenhum dos ${r.casesFailed} processo(s) pôde ser lido`;
  return null;
}

const BLOCKED_PAUSE = "Pausado: o tribunal bloqueou a conta usada neste acesso.";
const REFUSED_PAUSE = "Pausado: o tribunal recusou a senha ou o 2º fator usado neste acesso.";

type CredentialHolder = { id: string; secretEnc: string; certificateId: string | null; authMethod: string; identity?: { secretEnc: string; certificateId: string | null; authMethod: string } | null };

/** A pessoa trocou a senha, o 2º fator ou o certificado desde que o trabalho começou? */
async function credentialChanged(access: CredentialHolder): Promise<boolean> {
  const current = await db.portalAccess.findUnique({ where: { id: access.id }, include: { identity: true } });
  if (!current) return true;
  const a = effectiveCredential(access);
  const b = effectiveCredential(current);
  return a.secretEnc !== b.secretEnc || a.certificateId !== b.certificateId;
}

/** Motivo da pausa por recusa em outro tribunal da mesma credencial, quando houver. */
async function pausedMessage(accessId: string): Promise<string | null> {
  const a = await db.portalAccess.findUnique({ where: { id: accessId }, select: { status: true, statusMessage: true } });
  const message = a?.status === "NEEDS_ACTION" ? a.statusMessage : null;
  return message && (message.startsWith(BLOCKED_PAUSE) || message.startsWith(REFUSED_PAUSE)) ? message : null;
}

/**
 * Os outros acessos que usam a mesma credencial: o login único do PJe; no eproc, os acessos da mesma pessoa com o mesmo
 * certificado.
 */
function sameCredential(access: { id: string; organizationId: string; userId: string; system: string; identityId: string | null; certificateId: string | null }) {
  const same = access.identityId ? { identityId: access.identityId }
    : access.system === "pje" ? { system: "pje", userId: access.userId, identityId: null }
    : access.system === EVOLUTION_EPROC_SYSTEM ? { system: access.system, userId: access.userId, certificateId: access.certificateId }
    : null;
  return same ? { organizationId: access.organizationId, id: { not: access.id }, ...same } : null;
}

/**
 * Conta bloqueada, senha ou 2º fator recusados: para os outros tribunais da mesma credencial (e tira da fila o que ia
 * tentar de novo), para não insistir e bloquear a conta.
 */
async function pauseSameCredential(access: Parameters<typeof sameCredential>[0], reason: string, now: Date) {
  const where = sameCredential(access);
  if (!where) return;
  const siblings = await db.portalAccess.findMany({ where: { ...where, enabled: true }, select: { id: true } });
  if (!siblings.length) return;
  const ids = siblings.map((s) => s.id);
  await db.robotJob.updateMany({ where: { accessId: { in: ids }, status: "QUEUED" }, data: { status: "FAILED", finishedAt: now, message: reason } });
  await db.portalAccess.updateMany({ where: { id: { in: ids } }, data: { status: "NEEDS_ACTION", statusAt: now, nextAttemptAt: null, statusMessage: `${reason} Confira os dados no portal oficial e use "Testar de novo".` } });
}

/** O login voltou a funcionar: libera os acessos que tinham sido pausados. */
async function resumeSameCredential(access: Parameters<typeof sameCredential>[0], now: Date) {
  const where = sameCredential(access);
  if (!where) return;
  const paused = { ...where, status: "NEEDS_ACTION", OR: [{ statusMessage: { startsWith: BLOCKED_PAUSE } }, { statusMessage: { startsWith: REFUSED_PAUSE } }] };
  await db.portalAccess.updateMany({ where: { ...paused, lastLoginAt: { not: null } }, data: { status: "CONNECTED", statusAt: now, statusMessage: "Liberado: a conta voltou a entrar no portal.", failureCount: 0 } });
  await db.portalAccess.updateMany({ where: paused, data: { status: "PENDING", statusAt: now, statusMessage: "Liberado: use \"Testar de novo\"." } });
}

/**
 * Minutos entre checagens automáticas do PJe dos TRTs (0 desliga). Só para acessos que já importaram o acervo uma vez.
 * Com sessão guardada e válida → CHECK_UPDATES (só HTTP, segundos); sem sessão → SYNC_PORTFOLIO (login com navegador,
 * que também renova a sessão e passa nos arquivados). `PJE_SYNC_INTERVAL_HOURS` antigo continua aceito.
 */
const PJE_CHECK_INTERVAL_MS = process.env.PJE_CHECK_INTERVAL_MIN !== undefined
  ? Math.max(0, Number(process.env.PJE_CHECK_INTERVAL_MIN) || 0) * 60_000
  : process.env.PJE_SYNC_INTERVAL_HOURS !== undefined ? Math.max(0, Number(process.env.PJE_SYNC_INTERVAL_HOURS) || 0) * 3_600_000 : 30 * 60_000;
let lastAutoCheck = 0;

/** eproc: cada atualização exige login com navegador (sem sessão reaproveitável), então o intervalo é maior. */
export const EPROC_CHECK_INTERVAL_MS = Math.max(0, Number(process.env.EPROC_CHECK_INTERVAL_MIN ?? 60) || 0) * 60_000;

/** Respeita a espera depois de falha. */
const waitOver = (now: Date) => ({ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] });

/**
 * Quem está conectado entra na fila quando: venceu o intervalo, tem falha esperando nova tentativa, ou entrou no portal e
 * nunca fez a primeira importação.
 */
function dueForSync(now: Date, intervalMs: number) {
  const before = new Date(now.getTime() - intervalMs);
  return {
    enabled: true, status: "CONNECTED",
    AND: [waitOver(now), { OR: [{ lastSyncAt: { lt: before } }, { lastNoticesAt: { lt: before } }, { failureCount: { gt: 0 }, nextAttemptAt: { lte: now } }, { lastSyncAt: null, lastLoginAt: { not: null } }] }],
  };
}

/** Primeiro login que falhou por motivo passageiro: tenta o teste de novo depois da espera (não fica parado em erro). */
async function enqueueDueLoginRetries(now: Date): Promise<number> {
  const due = await db.portalAccess.findMany({
    where: {
      enabled: true, status: "ERROR", failureCount: { gt: 0 }, nextAttemptAt: { lte: now }, jobs: { none: { status: { in: ["QUEUED", "RUNNING"] } } },
      OR: [{ system: "pje", target: { in: PJE_TARGETS.filter(isRegionalPjeTarget).map((t) => t.key) } }, { system: EVOLUTION_EPROC_SYSTEM, target: { in: EPROC_PORTAL_TARGETS.map((t) => t.key) } }],
    },
    select: { id: true, organizationId: true, system: true },
    take: 200,
  });
  for (const a of due) {
    await db.robotJob.create({ data: {
      organizationId: a.organizationId, accessId: a.id, kind: "LOGIN_TEST", runAfter: now,
      summary: { origin: a.system === "pje" ? EVOLUTION_PJE_JOB_ORIGIN : EVOLUTION_EPROC_JOB_ORIGIN, scheduled: true, terminalEvents: [{ at: now.toISOString(), level: "INFO", message: "Nova tentativa automática de login depois de uma falha passageira." }] },
    } });
  }
  return due.length;
}

/**
 * Atualização automática do eproc: acessos conectados que não rodam há EPROC_CHECK_INTERVAL_MIN (ou falharam) entram na
 * fila (login → lista de citações/intimações para a Central → processos novos).
 */
async function enqueueDueEprocSyncs(now: Date): Promise<number> {
  if (!EPROC_CHECK_INTERVAL_MS) return 0;
  const keys = EPROC_PORTAL_TARGETS.map((t) => t.key);
  const due = await db.portalAccess.findMany({
    // um lote de processos esperando a próxima fatia não segura a leitura de intimações
    where: { system: EVOLUTION_EPROC_SYSTEM, target: { in: keys }, ...dueForSync(now, EPROC_CHECK_INTERVAL_MS), jobs: { none: { status: { in: ["QUEUED", "RUNNING"] }, kind: { not: "SYNC_CASE" } } } },
    select: { id: true, organizationId: true },
    orderBy: { lastSyncAt: "asc" },
    take: 500,
  });
  const jitterMs = Math.max(0, Number(process.env.PJE_SCHEDULE_JITTER_SEC ?? (process.env.VITEST ? 0 : 120)) || 0) * 1000 * 5;
  for (const a of due) {
    await db.robotJob.create({ data: {
      organizationId: a.organizationId, accessId: a.id, kind: "SYNC_PORTFOLIO", runAfter: new Date(now.getTime() + Math.floor(Math.random() * jitterMs)),
      summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, scheduled: true, terminalEvents: [{ at: now.toISOString(), level: "INFO", message: "Atualização automática do eproc agendada (processos novos e citações/intimações)." }] },
    } });
  }
  return due.length + (await enqueueDueEprocCaseBatches(now));
}

/** Intervalo da busca automática dos processos de cada tribunal eproc ligado (padrão: 1 vez por dia). */
export const EPROC_CASE_SYNC_INTERVAL_MS = Math.max(0, Number(process.env.EPROC_CASE_SYNC_INTERVAL_HOURS ?? 24) || 0) * 3600_000;
/** O lote roda em fatias (EPROC_BATCH_SLICE), então pode levar todos os processos de uma vez. */
const EPROC_AUTO_BATCH_MAX = Math.max(1, Number(process.env.EPROC_AUTO_BATCH_MAX ?? 2000) || 2000);

/** Enquanto houver anexo por baixar, uma rodada extra só desses processos a cada EPROC_BACKFILL_INTERVAL_MIN (0 desliga). */
const EPROC_BACKFILL_INTERVAL_MS = Math.max(0, Number(process.env.EPROC_BACKFILL_INTERVAL_MIN ?? 120) || 0) * 60_000;

/**
 * Vinculação automática: sem ninguém clicar em "Sincronizar todos", cada acesso eproc conectado busca seus processos
 * (os nunca buscados primeiro) num lote com um único login, uma vez por intervalo.
 */
async function enqueueDueEprocCaseBatches(now: Date): Promise<number> {
  if (!EPROC_CASE_SYNC_INTERVAL_MS) return 0;
  const keys = EPROC_PORTAL_TARGETS.map((t) => t.key);
  const accesses = await db.portalAccess.findMany({
    where: { system: EVOLUTION_EPROC_SYSTEM, target: { in: keys }, enabled: true, status: "CONNECTED", organization: { deletedAt: null, suspendedAt: null }, AND: [{ OR: [{ failureCount: 0 }, waitOver(now)] }], jobs: { none: { kind: "SYNC_CASE", status: { in: ["QUEUED", "RUNNING"] } } } },
    select: { id: true, organizationId: true, userId: true, target: true },
    take: 200,
  });
  let created = 0;
  for (const a of accesses) {
    const recent = await db.robotJob.findMany({ where: { accessId: a.id, kind: "SYNC_CASE", summary: { path: ["batch"], equals: true } }, orderBy: { createdAt: "desc" }, take: 100, select: { createdAt: true, summary: true } });
    // o lote do dia leva todos; entre um e outro, só quem tem anexo por baixar (essas rodadas não adiam o lote do dia)
    const lastFull = recent.find((j) => !(j.summary as { backfill?: boolean } | null)?.backfill);
    const full = !lastFull || lastFull.createdAt.getTime() <= now.getTime() - EPROC_CASE_SYNC_INTERVAL_MS;
    if (!full && (!EPROC_BACKFILL_INTERVAL_MS || recent[0]!.createdAt.getTime() > now.getTime() - EPROC_BACKFILL_INTERVAL_MS)) continue;
    const target = EPROC_PORTAL_TARGETS.find((t) => t.key === a.target);
    if (!target || !EPROC_CASE_SYNC_COURTS.has(target.courtCode)) continue;
    const all = await eprocCaseIds(a.organizationId, target.courtCode, target.key, target.degree);
    // Nunca tentados primeiro (no início da lista, os do acervo); quem falhou no último lote vai para o fim.
    const results = await recentEprocResults(a.id, new Date(now.getTime() - 7 * 86_400_000));
    const rank = (id: string) => (!results.has(id) ? 0 : results.get(id) ? 1 : 2);
    const pending = full ? null : await eprocPendingCaseIds(a.organizationId, target.key);
    // na rodada extra, quem falhou no último lote espera o lote do dia
    const wanted = pending ? all.filter((id) => pending.has(id) && results.get(id) !== false) : all;
    const caseIds = [...wanted].sort((x, y) => rank(x) - rank(y)).slice(0, EPROC_AUTO_BATCH_MAX);
    if (!caseIds.length) continue;
    await db.robotJob.create({ data: {
      organizationId: a.organizationId, accessId: a.id, kind: "SYNC_CASE",
      message: `Na fila: ${full ? "busca automática" : "retomada dos anexos"} de ${caseIds.length} processo(s) com um único login.`,
      summary: { origin: EVOLUTION_EPROC_JOB_ORIGIN, batch: true, scheduled: true, ...(full ? {} : { backfill: true }), caseIds, requestedBy: a.userId, terminalEvents: [{ at: now.toISOString(), level: "INFO", message: full ? `Busca automática agendada: ${caseIds.length} processo(s) (primeiro os do acervo do eproc).` : `Retomada dos anexos pendentes: ${caseIds.length} processo(s).` }] },
    } });
    created++;
  }
  return created;
}

/** Agenda as checagens periódicas do PJe trabalhista (uma por acesso; nunca duplica trabalho aberto). */
export async function enqueueDuePjeSyncs(now: Date = new Date(), opts: { force?: boolean } = {}): Promise<number> {
  if (!evolutionJudicialLoginEnabled()) return 0;
  if (!opts.force && now.getTime() - lastAutoCheck < 60_000) return 0;
  lastAutoCheck = now.getTime();
  const kzKeys = PJE_TARGETS.filter((t) => isRegionalPjeTarget(t) && isKzTarget(t.key)).map((t) => t.key);
  const eproc = (await enqueueDueLoginRetries(now)) + (await enqueueDueEprocSyncs(now));
  if (!PJE_CHECK_INTERVAL_MS || !kzKeys.length) return eproc;
  const due = await db.portalAccess.findMany({
    where: { system: "pje", target: { in: kzKeys }, ...dueForSync(now, PJE_CHECK_INTERVAL_MS), jobs: { none: { status: { in: ["QUEUED", "RUNNING"] } } } },
    select: { id: true, organizationId: true, lastSyncAt: true, session: { select: { expiresAt: true, painelUserId: true } } },
    orderBy: { lastSyncAt: "asc" },
    take: 500,
  });
  // Espalha os horários (até PJE_SCHEDULE_JITTER_SEC, padrão 2 min; logins com navegador até 5x isso): 500 escritórios
  // vencendo no mesmo minuto não viram uma rajada no tribunal.
  const jitterMs = Math.max(0, Number(process.env.PJE_SCHEDULE_JITTER_SEC ?? (process.env.VITEST ? 0 : 120)) || 0) * 1000;
  for (const a of due) {
    // a primeira importação é sempre completa (com navegador), mesmo que já exista sessão
    const live = Boolean(a.lastSyncAt && a.session?.painelUserId && a.session.expiresAt.getTime() - 5 * 60_000 > now.getTime());
    const spread = Math.floor(Math.random() * jitterMs * (live ? 1 : 5));
    await db.robotJob.create({ data: {
      organizationId: a.organizationId, accessId: a.id, kind: live ? "CHECK_UPDATES" : "SYNC_PORTFOLIO", runAfter: new Date(now.getTime() + spread),
      summary: { origin: EVOLUTION_PJE_JOB_ORIGIN, scheduled: true, terminalEvents: [{ at: now.toISOString(), level: "INFO", message: live ? "Checagem automática agendada (sessão guardada, sem navegador)." : "Sincronização automática agendada (novo login: a sessão guardada expirou)." }] },
    } });
  }
  return due.length + eproc;
}

/**
 * Checagem leve (sem navegador): monta um contexto HTTP com a sessão guardada, lê o painel, as intimações de "Meus
 * Expedientes" e a linha do tempo dos processos ativos vencidos. Se o PJe recusar a sessão mesmo depois de renovar o
 * token, descarta a sessão e agenda um login com navegador na hora.
 */
async function runPjeCheck(args: {
  job: { id: string };
  access: CredentialHolder & { organizationId: string; userId: string; target: string; failureCount: number };
  target: PjeTarget;
  deps: RobotDeps;
  now: () => Date;
  recordProgress: (message: string, level?: "INFO" | "SUCCESS" | "WARN" | "ERROR") => Promise<void>;
  finishJob: (status: string, message: string, summary?: object) => Promise<void>;
}): Promise<{ status: string }> {
  const { job, access, target, deps, now, recordProgress, finishJob } = args;
  const relogin = async (reason: string) => {
    await expirePjeSession(access.id, now());
    const open = await db.robotJob.findFirst({ where: { accessId: access.id, kind: "SYNC_PORTFOLIO", status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
    if (!open) await db.robotJob.create({ data: { organizationId: access.organizationId, accessId: access.id, kind: "SYNC_PORTFOLIO", summary: { origin: EVOLUTION_PJE_JOB_ORIGIN, scheduled: true, relogin: true, terminalEvents: [{ at: now().toISOString(), level: "INFO", message: `Novo login agendado: ${reason}` }] } } });
    await finishJob("DONE", `${reason} Novo login com navegador agendado.`, { code: "SESSION_EXPIRED" });
    return { status: "DONE" };
  };
  const session = await loadPjeSession(access.id, now());
  if (!session) return relogin("A sessão guardada do PJe expirou.");
  // Credencial trocada ou pausada durante a checagem: o resultado não sobrescreve o estado do acesso.
  const superseded = async () => (await credentialChanged(access)) || Boolean(await pausedMessage(access.id));
  const failed = async (message: string, extra: object = {}, maxWaitMs = Infinity) => {
    const failureCount = access.failureCount + 1;
    if (!(await superseded())) await db.portalAccess.update({ where: { id: access.id }, data: { failureCount, nextAttemptAt: new Date(now().getTime() + Math.min(maxWaitMs, transientDelayMs(failureCount))), statusMessage: message.slice(0, 400), statusAt: now() } });
    await finishJob("FAILED", message, extra);
    return { status: "FAILED" };
  };
  const owner = await resolveTenantContext(access.userId, access.organizationId, {});
  if (!owner) return failed("A pessoa dona deste acesso não tem mais acesso ao escritório.");
  await recordProgress(`Sessão guardada aberta (válida até ${session.expiresAt.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}); checagem sem navegador.`);
  const viaProxy = !session.direct && Boolean(process.env.ROBOT_PJE_PROXY?.trim()) && proxyAppliesTo(target.key);
  let http: Awaited<ReturnType<typeof openPjeHttpSession>> | null = null;
  try {
    http = await (deps.openPjeHttp ?? openPjeHttpSession)(session, target.key);
    const result = await (deps.syncPjeAcervo ?? syncPjeKzAcervo)({
      http: { client: kzClientFor(http.request, target.origin, { slowNetwork: viaProxy }), painelUserId: session.painelUserId }, mode: "check", slowNetwork: viaProxy,
      target, access, ctx: owner, jobId: job.id, onProgress: recordProgress,
      heartbeat: async () => { await db.robotJob.update({ where: { id: job.id }, data: { startedAt: now() } }).catch(() => undefined); },
    });
    const stale = await superseded();
    if (!stale) await savePjeSession({ accessId: access.id, organizationId: access.organizationId, context: http.request, target, direct: session.direct, now: now() }).catch((error) => logger.warn("robot.pje_session_save_failed", { jobId: job.id, error: sanitizeError(error) }));
    const noticesRead = result.noticesComplete === true;
    const partial = pjePartial(result);
    if (partial) {
      if (noticesRead) await db.portalAccess.update({ where: { id: access.id }, data: { lastNoticesAt: now() } });
      return await failed(`Checagem parcial: ${partial}. Nova tentativa automática mais tarde.`, { pjeAcervo: result, code: "PARTIAL" }, result.status === "partial" && noticesRead ? PARTIAL_MAX_WAIT_MS : undefined);
    }
    if (!stale) await db.portalAccess.update({ where: { id: access.id }, data: {
      lastSyncAt: now(), ...(noticesRead ? { lastNoticesAt: now() } : {}), failureCount: 0, nextAttemptAt: null, status: "CONNECTED", statusAt: now(),
      statusMessage: `Checado em ${now().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}: ${result.newEvents} movimentação(ões), ${result.newDocuments} documento(s) e ${result.newNotices} intimação(ões) novas.`,
    } });
    await finishJob("DONE", result.message, { pjeAcervo: result, code: "OK" });
    return { status: "DONE" };
  } catch (error) {
    // Bloqueio do firewall não é sessão vencida: mantém a sessão e espera (espera crescente), sem abrir um login novo na hora.
    if (error instanceof KzApiError && error.firewall) {
      await recordProgress(error.message, "WARN");
      return failed(`${error.message} A sessão guardada foi mantida; nova tentativa mais tarde. Se persistir, peça à TI do tribunal a liberação do IP do servidor.`, { code: "FIREWALL_BLOCKED" });
    }
    if (error instanceof KzApiError && (error.status === 401 || error.status === 403)) return relogin("O PJe não aceitou mais a sessão guardada.");
    logger.warn("robot.pje_check_failed", { jobId: job.id, error: sanitizeError(error) });
    return failed(`Checagem não concluída: ${(error instanceof Error ? error.message : "erro").replace(/[\r\n]+/g, " ").slice(0, 200)}. Nova tentativa automática mais tarde.`, { code: "CHECK_FAILED" });
  } finally {
    await http?.close().catch(() => undefined);
  }
}

/** Processa a fila até esvaziar (ou até `maxJobs`). Devolve quantos trabalhos rodou. */
export async function drainQueue(deps: RobotDeps, maxJobs = 10): Promise<number> {
  if (!BOX_AVAILABLE && !evolutionJudicialLoginEnabled()) return 0;
  await recoverStuckJobs((deps.now ?? (() => new Date()))());
  await enqueueDuePjeSyncs((deps.now ?? (() => new Date()))()).catch((error) => logger.warn("robot.pje_autosync_enqueue_failed", { error: sanitizeError(error) }));
  let n = 0;
  while (n < maxJobs) {
    const c = await claimNextJob((deps.now ?? (() => new Date()))());
    if (!c) break;
    await runJob(c.id, deps);
    n++;
  }
  return n;
}

/**
 * Faixas em paralelo. Sem `httpConcurrency`: `concurrency` faixas que pegam qualquer trabalho. Com `httpConcurrency`:
 * `concurrency` faixas de NAVEGADOR (login, importação) e `httpConcurrency` faixas de HTTP (checagens leves), ao mesmo
 * tempo — uma checagem de segundos nunca espera atrás de uma importação de minutos. Cada faixa pega trabalho até a fila
 * esvaziar; enquanto outra ainda roda, a parada volta a olhar a fila a cada `pollMs`. Devolve quantos trabalhos rodou.
 */
export async function drainQueueParallel(deps: RobotDeps, concurrency: number, opts: { pollMs?: number; tickMs?: number; shouldStop?: () => boolean; httpConcurrency?: number; role?: "all" | "browser" | "http" } = {}): Promise<number> {
  if (!BOX_AVAILABLE && !evolutionJudicialLoginEnabled()) return 0;
  const now = deps.now ?? (() => new Date());
  const schedule = async () => {
    await recoverStuckJobs(now()).catch((error) => logger.warn("robot.recover_failed", { error: sanitizeError(error) }));
    await enqueueDuePjeSyncs(now()).catch((error) => logger.warn("robot.pje_autosync_enqueue_failed", { error: sanitizeError(error) }));
  };
  await schedule();
  const pollMs = opts.pollMs ?? 10_000;
  let running = 0;
  let total = 0;
  const lane = (jobClass: JobClass) => async () => {
    for (;;) {
      if (opts.shouldStop?.()) return;
      let c: Claimed | null;
      try {
        c = await claimNextJob(now(), { jobClass });
      } catch (error) {
        // banco fora do ar por um instante: não derruba as outras faixas (e o navegador que estão usando)
        logger.warn("robot.claim_failed", { error: sanitizeError(error) });
        if (running === 0) return;
        c = null;
      }
      if (c) {
        running++;
        try {
          await runJob(c.id, deps);
        } catch (error) {
          logger.warn("robot.job_crashed", { jobId: c.id, error: sanitizeError(error) });
        } finally {
          running--;
          total++;
        }
        continue;
      }
      if (running === 0) return;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
  const n = (v: number) => Math.max(0, Math.floor(v));
  const role = opts.role ?? "all";
  const lanes = opts.httpConcurrency === undefined && role === "all"
    ? Array.from({ length: Math.max(1, n(concurrency)) }, () => lane("any"))
    : [
      ...(role === "http" ? [] : Array.from({ length: Math.max(1, n(concurrency)) }, () => lane("browser"))),
      ...(role === "browser" ? [] : Array.from({ length: Math.max(1, n(opts.httpConcurrency ?? 4)) }, () => lane("http"))),
    ];
  // agendador e recuperação de travados têm relógio próprio: um lote longo não segura os outros escritórios
  const timer = setInterval(() => { void schedule(); }, opts.tickMs ?? 60_000);
  timer.unref?.();
  try {
    await Promise.all(lanes.map((l) => l()));
  } finally {
    clearInterval(timer);
  }
  return total;
}

/** Sinal de vida do robô: uma única linha em job_runs, atualizada a cada minuto pelo worker. */
export async function beatRobotHeartbeat(now: Date = new Date()): Promise<void> {
  const data = { status: "OK", startedAt: now, finishedAt: now };
  const [last, ...old] = await db.jobRun.findMany({ where: { job: ROBOT_HEARTBEAT_JOB }, orderBy: { startedAt: "desc" }, select: { id: true } });
  if (!last) await db.jobRun.create({ data: { job: ROBOT_HEARTBEAT_JOB, ...data } });
  else await db.jobRun.updateMany({ where: { id: last.id }, data });
  if (old.length) await db.jobRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
}
