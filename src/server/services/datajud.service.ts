import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { datajudAlias, datajudApiKey, DatajudError, fetchDatajud, newDatajudMovements, testDatajudKey, type DatajudInstance, type DatajudResult } from "@/lib/datajud/client";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { recordAppError } from "@/server/job-runs";
import { runCapability } from "@/server/judicial/orchestrator";
import { audit } from "./audit.service";
import { assertCaseVisible } from "./case.service";

/**
 * Box 3.0: o DataJud é uma fonte pública (sem autenticação de tribunal, sem certificado, sem sessão) e por
 * isso NÃO depende de `BOX_AVAILABLE` — essa chave continua reservada ao Box autenticado (PJe/eproc,
 * certificados, sessões) que segue retirado. Cada consulta real passa pelo orquestrador (`runCapability`),
 * que grava a evidência de funcionamento usada pela matriz de cobertura do Box 3.0.
 */
export type DatajudStatus = { keyConfigured: boolean; orgEnabled: boolean; lastTest: { at: Date; ok: boolean; reason: string | null } | null };
export type DatajudSyncResult = { alias: string; found: boolean; total: number; imported: number; classe: string | null; orgaoJulgador: string | null; warning: string | null };
export type DatajudCaseState = { queued: boolean; running: boolean; syncedAt: Date | null; attemptedAt: Date | null; nextAt: Date | null; error: string | null; warning: string | null; instances: DatajudInstance[] };

export async function datajudStatus(ctx: TenantContext): Promise<DatajudStatus> {
  assertCan(ctx, "cases:read");
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { datajudEnabled: true } });
  const check = await db.auditLog.findFirst({ where: { organizationId: ctx.organizationId, resourceId: ctx.organizationId, action: { in: ["datajud.connection_test", "datajud.connection_test_failed", "datajud.key_saved"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { action: true, createdAt: true, metadata: true } });
  const reason = check?.metadata && typeof check.metadata === "object" && !Array.isArray(check.metadata) && typeof check.metadata.reason === "string" ? check.metadata.reason : null;
  return { keyConfigured: Boolean(datajudApiKey()), orgEnabled: Boolean(org?.datajudEnabled), lastTest: check && check.action !== "datajud.key_saved" ? { at: check.createdAt, ok: check.action === "datajud.connection_test", reason } : null };
}

/** Liga/desliga a consulta ao DataJud (o número do processo é enviado ao CNJ). Exige `integrations:manage`. */
export async function setOrgDatajudEnabled(ctx: TenantContext, enabled: boolean) {
  assertCan(ctx, "integrations:manage");
  await db.organization.update({ where: { id: ctx.organizationId }, data: { datajudEnabled: enabled } });
  await audit({ action: enabled ? "datajud.enable" : "datajud.disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Consulta em andamento há mais tempo que isso foi interrompida (cada uma dura no máximo 5 minutos). */
const STALE_MS = 10 * 60_000;
/** Intervalo entre consultas automáticas de um processo que deu certo. */
const REFRESH_MS = 24 * 3_600_000;
/** Resultado parcial: volta logo para completar. */
const PARTIAL_RETRY_MS = 3_600_000;
/** Falhou: 30 min, 1 h, 2 h… até 1 dia. */
const failureRetryMs = (failures: number) => Math.min(REFRESH_MS, 30 * 60_000 * 2 ** Math.max(0, failures - 1));

type Fetcher = (cnj: string) => Promise<DatajudResult>;
type Actor = { organizationId: string; userId: string | null; meta?: TenantContext["meta"] };

/** Confere se o processo pode ser consultado e devolve o número CNJ. */
async function assertSyncable(organizationId: string, caseId: string) {
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { datajudEnabled: true } });
  if (!org?.datajudEnabled) throw new ConflictError("A consulta ao DataJud está desligada neste escritório.");
  const c = await db.case.findFirstOrThrow({ where: { id: caseId, organizationId }, select: { number: true, confidential: true, datajudSyncedAt: true, datajudClass: true, datajudCourtUnit: true, updatedAt: true } });
  if (c.confidential) throw new ValidationError("Processos sigilosos não são consultados em serviços externos.");
  if (!c.number) throw new ValidationError("Informe o número CNJ do processo para consultar o DataJud.");
  if (!datajudAlias(c.number)) throw new ValidationError("Este tribunal não é coberto pelo DataJud.");
  return { ...c, number: c.number };
}

/** Erro interno (banco etc.): costuma passar sozinho. */
const INTERNAL_RETRY_MS = 30 * 60_000;

/** Faz uma consulta, grava os andamentos novos e deixa registrado o que aconteceu (sucesso, aviso ou erro). */
async function performSync(actor: Actor, caseId: string, fetcher?: Fetcher): Promise<DatajudSyncResult> {
  const { organizationId, userId, meta } = actor;
  const c = await assertSyncable(organizationId, caseId);
  const cnj = c.number;
  const key = datajudApiKey();
  const saveState = (data: Omit<Prisma.CaseDatajudStateUncheckedCreateInput, "caseId" | "organizationId">) =>
    db.caseDatajudState.upsert({ where: { caseId }, create: { caseId, organizationId, ...data }, update: data });
  const fail = async (code: string, message: string) => {
    const prev = await db.caseDatajudState.findUnique({ where: { caseId }, select: { failures: true } });
    const failures = (prev?.failures ?? 0) + 1;
    const now = new Date();
    await saveState({ queuedAt: null, queuedById: null, startedAt: null, attemptedAt: now, nextAt: new Date(now.getTime() + failureRetryMs(failures)), failures, errorCode: code, errorMessage: message.slice(0, 500), warning: null });
    // A rotina insiste sozinha: na auditoria entram os pedidos de pessoas e a primeira falha de cada sequência.
    if (userId || failures === 1) await audit({ action: "datajud.sync_failed", organizationId, userId, resourceType: "case", resourceId: caseId, metadata: { reason: code }, meta });
  };

  try {
    const r = await runCapability(
      {
        organizationId,
        connectorKey: "datajud",
        operation: "getCase",
        accessMethod: "OFFICIAL_API",
        courtCode: datajudAlias(cnj) ?? "*",
        outcomeOf: (res: DatajudResult) => ({
          outcome: res.found && !res.warning ? "PASSED" : "INCONCLUSIVE",
          summary: res.found ? `Processo localizado; ${res.movements.length} andamento(s) recebido(s).${res.warning ? " Resposta parcial." : ""}` : "Processo não localizado no DataJud.",
          details: { found: res.found, movements: res.movements.length },
        }),
      },
      () => (fetcher ? fetcher(cnj) : fetchDatajud(cnj, key)),
    );
    // O número pode ter sido corrigido (ou o sigilo ligado) enquanto o CNJ respondia: não grava dados de outro processo.
    const current = await db.case.findFirst({ where: { id: caseId, organizationId }, select: { number: true, confidential: true } });
    if (!current || current.number !== cnj || current.confidential) throw new ValidationError("O processo mudou durante a consulta. Nada foi importado; consulte de novo.");
    let imported = 0;
    if (r.found && r.movements.length) {
      const existing = await db.caseEvent.findMany({ where: { organizationId, caseId, kind: "DATAJUD_MOVEMENT" }, select: { externalKey: true, description: true } });
      const rows = newDatajudMovements(r.movements, existing).map(({ movement: m, externalKey }) => ({
        organizationId,
        caseId,
        source: "IMPORTED" as const,
        kind: "DATAJUD_MOVEMENT",
        title: m.name,
        description: m.complements.length ? m.complements.join("; ") : null,
        occurredAt: m.at,
        externalKey,
        createdById: userId,
      }));
      imported = (await db.caseEvent.createMany({ data: rows, skipDuplicates: true })).count;
    }
    const classe = r.found ? r.classe : c.datajudClass;
    const unit = r.found ? r.orgaoJulgador : c.datajudCourtUnit;
    const changed = imported > 0 || classe !== c.datajudClass || unit !== c.datajudCourtUnit;
    // Consulta sem novidade não "atualiza" o processo (senão a rotina embaralharia as listas por data de alteração).
    await db.case.update({ where: { id: caseId }, data: { datajudSyncedAt: new Date(), datajudClass: classe, datajudCourtUnit: unit, ...(changed ? {} : { updatedAt: c.updatedAt }) } });
    const warning = r.warning ?? (r.found ? null : "O DataJud não retornou este processo. Ele pode não estar publicado ainda ou ser sigiloso.");
    const now = new Date();
    await saveState({ queuedAt: null, queuedById: null, startedAt: null, attemptedAt: now, nextAt: new Date(now.getTime() + (r.warning ? PARTIAL_RETRY_MS : REFRESH_MS)), failures: 0, errorCode: null, errorMessage: null, warning, ...(r.found ? { instances: (r.instances ?? []) as Prisma.InputJsonValue } : {}) });
    if (userId || imported > 0) await audit({ action: "datajud.sync", organizationId, userId, resourceType: "case", resourceId: caseId, metadata: { alias: r.alias, found: r.found, imported, partial: Boolean(r.warning) }, meta });
    return { alias: r.alias, found: r.found, total: r.movements.length, imported, classe: r.classe, orgaoJulgador: r.orgaoJulgador, warning: r.warning ?? null };
  } catch (e) {
    if (e instanceof ValidationError) throw e;
    if (e instanceof DatajudError) {
      await fail(e.code, e.message);
      throw new ConflictError(e.message);
    }
    await fail("INTERNAL", "Erro interno ao gravar os andamentos. Já foi registrado; o sistema vai tentar de novo.");
    await recordAppError("datajud", e);
    throw e;
  }
}

/** Consulta e espera o resultado (pode levar minutos). A tela usa `requestDatajudSync`, que não espera. */
export async function syncCaseFromDatajud(ctx: TenantContext, caseId: string, fetcher?: Fetcher): Promise<DatajudSyncResult> {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  return performSync({ organizationId: ctx.organizationId, userId: ctx.userId, meta: ctx.meta }, caseId, fetcher);
}

/**
 * Trava o processo para uma consulta; `false` quando outra já está rodando ou ele deixou de ser elegível desde que foi
 * escolhido (excluído, encerrado, desvinculado, já consultado). Pedido da tela vale para encerrado e desvinculado.
 */
async function claim(organizationId: string, caseId: string): Promise<boolean> {
  await db.caseDatajudState.createMany({ data: [{ caseId, organizationId }], skipDuplicates: true });
  const now = new Date();
  const r = await db.caseDatajudState.updateMany({
    where: {
      caseId,
      organizationId,
      organization: { deletedAt: null, suspendedAt: null },
      case: { deletedAt: null },
      AND: [
        { OR: [{ startedAt: null }, { startedAt: { lt: new Date(now.getTime() - STALE_MS) } }] },
        { OR: [
          { queuedAt: { not: null } },
          { OR: [{ nextAt: null }, { nextAt: { lte: now } }], case: { status: { notIn: ["CLOSED", "ARCHIVED"] }, archivedAt: null, courtMonitoring: true } },
        ] },
      ],
    },
    data: { startedAt: now },
  });
  return r.count === 1;
}

export type DatajudJobOutcome = "OK" | "PARTIAL" | "FAILED" | "BUSY" | "SKIPPED";

/** Uma consulta em segundo plano (pedido da tela ou rotina). Nunca lança: o que deu errado fica gravado no processo. */
export async function runDatajudJob(organizationId: string, caseId: string, fetcher?: Fetcher): Promise<DatajudJobOutcome> {
  if (!(await claim(organizationId, caseId))) return "BUSY";
  const state = await db.caseDatajudState.findUniqueOrThrow({ where: { caseId }, select: { queuedById: true } });
  let outcome: DatajudJobOutcome;
  let message: string;
  try {
    const r = await performSync({ organizationId, userId: state.queuedById }, caseId, fetcher);
    outcome = r.warning ? "PARTIAL" : "OK";
    message = r.warning ?? (r.found ? `${r.imported} andamento(s) novo(s) de ${r.total}.` : "Não encontrado no DataJud (pode ser sigiloso ou ainda não indexado).");
  } catch (e) {
    message = e instanceof ConflictError || e instanceof ValidationError ? e.message : "Erro interno ao consultar o DataJud.";
    outcome = e instanceof ValidationError ? "SKIPPED" : "FAILED";
    // Só recusa de cadastro/configuração espera dias; falha interna passageira volta logo.
    const refused = e instanceof ConflictError || e instanceof ValidationError;
    // Recusas anteriores à consulta (desligado, sigiloso, sem número) também aparecem na tela e saem da fila.
    await db.caseDatajudState.updateMany({ where: { caseId, startedAt: { not: null } }, data: { startedAt: null, queuedAt: null, queuedById: null, attemptedAt: new Date(), nextAt: new Date(Date.now() + (refused ? 7 * REFRESH_MS : INTERNAL_RETRY_MS)), errorCode: refused ? "CONFIG" : "INTERNAL", errorMessage: message.slice(0, 500) } });
    if (!refused) logger.error("datajud.job_failed", { caseId, error: e instanceof Error ? e.message : String(e) });
  }
  // Fecha os itens de importação em lote que esperavam esta consulta.
  await db.caseImportItem.updateMany({ where: { organizationId, caseId, syncStatus: "PARTIAL" }, data: { syncStatus: outcome === "FAILED" || outcome === "SKIPPED" ? "FAILED" : "OK", syncMessage: message.slice(0, 200) } });
  return outcome;
}

/** Roda depois de a resposta sair. Fora de uma requisição (rotina, scripts) `after` não existe: a rotina `datajud` pega da fila. */
function startSoon(organizationId: string, caseId: string): void {
  try {
    after(() => runDatajudJob(organizationId, caseId).catch((e) => logger.warn("datajud.start_failed", { caseId, error: e instanceof Error ? e.message : String(e) })));
  } catch {
    // fora de requisição: fica na fila
  }
}

/**
 * Põe o processo na fila e devolve na hora: ninguém fica preso na tela esperando o CNJ.
 * `start: false` (lotes) só enfileira: a rotina consulta aos poucos.
 */
export async function requestDatajudSync(ctx: TenantContext, caseId: string, opts: { start?: boolean } = {}): Promise<void> {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  await assertSyncable(ctx.organizationId, caseId);
  const data = { queuedAt: new Date(), queuedById: ctx.userId };
  await db.caseDatajudState.upsert({ where: { caseId }, create: { caseId, organizationId: ctx.organizationId, ...data }, update: data });
  if (opts.start ?? true) startSoon(ctx.organizationId, caseId);
}

export async function datajudCaseState(ctx: TenantContext, caseId: string): Promise<DatajudCaseState> {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const c = await db.case.findFirstOrThrow({ where: { id: caseId, organizationId: ctx.organizationId }, select: { datajudSyncedAt: true, datajudState: true } });
  const s = c.datajudState;
  const running = Boolean(s?.startedAt && s.startedAt.getTime() > Date.now() - STALE_MS);
  return { queued: Boolean(s?.queuedAt) && !running, running, syncedAt: c.datajudSyncedAt, attemptedAt: s?.attemptedAt ?? null, nextAt: s?.nextAt ?? null, error: s?.errorMessage ?? null, warning: s?.warning ?? null, instances: Array.isArray(s?.instances) ? (s.instances as unknown as DatajudInstance[]) : [] };
}

export type DatajudRoutineResult = { selected: number; ok: number; partial: number; failed: number; skipped: number; busy: number };

/**
 * Rotina automática: reveza entre os escritórios (o 1º de cada um antes do 2º de qualquer um); dentro de cada um, primeiro
 * os pedidos da tela, depois os processos há mais tempo sem consulta. Fica de fora quem é
 * sigiloso, encerrado, do acervo, desvinculado do tribunal ou de escritório com DataJud desligado (pedido da tela em
 * processo encerrado ou desvinculado continua valendo). Para de começar consultas novas quando o tempo do lote acaba.
 */
export async function runDatajudRoutine(opts: { limit?: number; concurrency?: number; budgetMs?: number; fetcher?: Fetcher; organizationId?: string } = {}): Promise<DatajudRoutineResult> {
  const { limit = 40, concurrency = 2, budgetMs = 4 * 60_000, fetcher } = opts;
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_MS);
  const due = await db.$queryRaw<{ id: string; organizationId: string }[]>`
    SELECT id, "organizationId" FROM (
    SELECT c.id, c.organization_id AS "organizationId", s.queued_at AS queued_at,
      COALESCE(s.attempted_at, c.datajud_synced_at) AS last_at, c.created_at AS created_at,
      row_number() OVER (PARTITION BY c.organization_id ORDER BY s.queued_at ASC NULLS LAST, COALESCE(s.attempted_at, c.datajud_synced_at) ASC NULLS FIRST, c.created_at ASC) AS turn
    FROM cases c
    JOIN organizations o ON o.id = c.organization_id
    LEFT JOIN case_datajud_states s ON s.case_id = c.id
    WHERE o.datajud_enabled AND o.deleted_at IS NULL AND o.suspended_at IS NULL
      AND c.deleted_at IS NULL AND NOT c.confidential AND c.number IS NOT NULL AND c.number <> ''
      AND (s.started_at IS NULL OR s.started_at < ${stale})
      AND (s.queued_at IS NOT NULL OR (
        c.status NOT IN ('CLOSED', 'ARCHIVED') AND c.archived_at IS NULL AND c.court_monitoring
        AND (s.next_at IS NULL OR s.next_at <= ${now})
      ))
      ${opts.organizationId ? Prisma.sql`AND c.organization_id = ${opts.organizationId}::uuid` : Prisma.empty}
    ) due
    ORDER BY turn ASC, queued_at ASC NULLS LAST, last_at ASC NULLS FIRST, created_at ASC
    LIMIT ${limit}`;
  const total: DatajudRoutineResult = { selected: due.length, ok: 0, partial: 0, failed: 0, skipped: 0, busy: 0 };
  const key = { OK: "ok", PARTIAL: "partial", FAILED: "failed", SKIPPED: "skipped", BUSY: "busy" } as const;
  const deadline = Date.now() + budgetMs;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, async () => {
    while (next < due.length && Date.now() < deadline) {
      const it = due[next++]!;
      try {
        total[key[await runDatajudJob(it.organizationId, it.id, fetcher)]]++;
      } catch (e) {
        total.failed++;
        await recordAppError("datajud", e);
      }
    }
  }));
  return total;
}

/** Uso exclusivamente no servidor; a chave nunca é devolvida ao navegador. */
export async function testOrgDatajud(ctx: TenantContext, test: (key: string) => Promise<void> = testDatajudKey) {
  assertCan(ctx, "integrations:manage");
  const key = datajudApiKey();
  try {
    await runCapability({ organizationId: ctx.organizationId, connectorKey: "datajud", operation: "checkAvailability", accessMethod: "OFFICIAL_API" }, () => test(key));
  }
  catch (e) {
    if (!(e instanceof DatajudError)) throw e;
    await audit({ action: "datajud.connection_test_failed", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, metadata: { reason: e.code }, meta: ctx.meta });
    throw new ConflictError(e.message);
  }
  await audit({ action: "datajud.connection_test", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, meta: ctx.meta });
}
