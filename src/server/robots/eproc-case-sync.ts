import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { DISK_FLOOR_MESSAGE, hasDiskRoom } from "@/lib/storage/disk-guard";
import { EPROC_CASE_SYNC_COURTS, type EprocPortalTarget } from "@/lib/robots/eproc/targets";
import type { TenantContext } from "@/server/context";
import { sanitizeError } from "@/server/job-runs";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { ingestCourtSync } from "@/server/services/court-sync-ingest.service";
import { ingestCourtDocument } from "@/server/services/court-document-ingest.service";

/**
 * Sincronização de UM processo eproc dentro do robô do LegalOS (motor único do cofre).
 *
 * O login é feito antes, pelo `loginEprocPortal`, com certificado A1 + TOTP do cofre. Esta função recebe a página já
 * autenticada e reutiliza a mesma captura validada no Box Lab (`EprocBrowserSession.lookup`), sem abrir janela local
 * e sem perfil persistente. O resultado vai direto para a ingestão do LegalOS (eventos → recibo → documentos), no
 * processo escolhido pela pessoa (`caseId`). Somente leitura: nada é enviado ao tribunal.
 *
 * O ponto de sincronização (eventos já vistos, anexos salvos/pendentes/falhos) fica em `eproc_case_sync_states`, por
 * escritório + processo + destino, e só é gravado DEPOIS da ingestão — então ele reflete o que realmente está no LegalOS.
 */

/** Rodadas de captura de anexos por trabalho (cada rodada baixa um lote). Mantém o trabalho abaixo do limite de 10 min. */
const MAX_ROUNDS = Math.max(1, Math.min(10, Number(process.env.EPROC_CASE_SYNC_ROUNDS ?? 4) || 4));
const TIME_BUDGET_MS = 6 * 60_000;

export type CaseSyncProgress = (message: string, level?: "INFO" | "SUCCESS" | "WARN" | "ERROR") => Promise<void>;

export type CaseSyncSummary = {
  caseId: string;
  processNumber: string | null;
  status: "complete" | "partial" | "failed";
  events: number;
  insertedEvents: number;
  documents: number;
  transferredDocuments: number;
  failedDocuments: number;
  pendingDocuments: number;
  courtSyncId: string | null;
  message: string;
};

type LookupResult = {
  status: string;
  reason?: string;
  message?: string;
  data?: Record<string, unknown> & { processNumber?: string; events?: unknown[]; incremental?: { pendingDocuments?: unknown[]; documentsSaved?: unknown[] } };
};

type SyncState = { documents?: Record<string, { label?: string; eventNumber?: string; status?: string; lastError?: string | null; sizeBytes?: number; sha256?: string }> } & Record<string, unknown>;

async function loadState(organizationId: string, caseId: string, target: string): Promise<SyncState | null> {
  const rows = await db.$queryRaw<{ state: SyncState }[]>`SELECT state FROM eproc_case_sync_states WHERE organization_id = ${organizationId}::uuid AND case_id = ${caseId}::uuid AND target = ${target}`;
  return rows[0]?.state ?? null;
}

async function saveState(organizationId: string, caseId: string, target: string, state: SyncState) {
  const json = JSON.stringify(state);
  await db.$executeRaw`INSERT INTO eproc_case_sync_states (organization_id, case_id, target, state, updated_at)
    VALUES (${organizationId}::uuid, ${caseId}::uuid, ${target}, ${json}::jsonb, now())
    ON CONFLICT (organization_id, case_id, target) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`;
}

const digits = (v: string) => v.replace(/\D/g, "");

type SyncOptions = {
  page: Page;
  target: EprocPortalTarget;
  ctx: TenantContext;
  caseId: string;
  jobId: string;
  onProgress: CaseSyncProgress;
  /** Em lote: 1 rodada por processo (eventos + um lote de anexos); a retrocarga continua nas próximas execuções. */
  maxRounds?: number;
};

export async function syncEprocCase(opts: SyncOptions): Promise<CaseSyncSummary> {
  // Sem limite de tamanho, os anexos esperam a ingestão em disco, não na memória do robô.
  const dir = await mkdtemp(path.join(tmpdir(), "legalos-eproc-"));
  try {
    return await syncCase(opts, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function syncCase(opts: SyncOptions, dir: string): Promise<CaseSyncSummary> {
  const { page, target, ctx, caseId, jobId, onProgress } = opts;
  const rounds = Math.max(1, Math.min(MAX_ROUNDS, opts.maxRounds ?? MAX_ROUNDS));
  const base: CaseSyncSummary = { caseId, processNumber: null, status: "failed", events: 0, insertedEvents: 0, documents: 0, transferredDocuments: 0, failedDocuments: 0, pendingDocuments: 0, courtSyncId: null, message: "" };
  if (!EPROC_CASE_SYNC_COURTS.has(target.courtCode)) return { ...base, message: `A sincronização de processos ainda não está disponível para ${target.label}.` };

  const kase = await db.case.findFirst({ where: { id: caseId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, number: true } });
  if (!kase?.number || digits(kase.number).length !== 20) return { ...base, message: "O processo não tem número CNJ válido para consultar." };
  base.processNumber = kase.number;

  // Lote por rodada (lido pelo módulo do Box Lab na importação).
  process.env.BOX_LAB_DOCUMENTS_PER_SYNC ??= "10";
  const [{ EprocBrowserSession }, { normalizeProcessSync }] = await Promise.all([
    import("../../../box-lab-ui/adapters/tjsp-eproc-browser-session.mjs"),
    import("../../../box-lab-ui/contracts/normalize-process-sync.mjs"),
  ]);

  const stateKey = target.courtCode === "TJSP" ? digits(kase.number) : `${target.courtCode}:${digits(kase.number)}`;
  const syncStates = new Map<string, SyncState>();
  const previous = await loadState(ctx.organizationId, caseId, target.key);
  if (previous) syncStates.set(stateKey, previous);
  const captured = new Map<string, string>(); // chave do anexo → arquivo temporário
  let refusal = ""; // motivo que a pessoa pode resolver (ex.: espaço do plano ou do disco); vai na mensagem final
  // Anexos já no processo (a chave do anexo fecha a chave do documento, nos dois graus). Excluído pela pessoa conta como
  // guardado: não volta sozinho. O que o ponto de sincronização diz "salvo" e não está aqui é baixado de novo.
  const stored = new Set((await db.document.findMany({
    where: { organizationId: ctx.organizationId, caseId, externalKey: { startsWith: `court:${target.courtCode}:EPROC` } },
    select: { externalKey: true },
  })).map((d) => d.externalKey!.split(":").at(-1)!));

  const session = new EprocBrowserSession({
    tribunal: target.courtCode,
    hostname: new URL(target.loginUrl).hostname,
    syncStates,
    persist: async () => undefined,
    saveDocument: async (documentKey: string, bytes: Buffer) => {
      const file = path.join(dir, documentKey);
      await writeFile(file, bytes, { mode: 0o600 });
      captured.set(documentKey, file);
    },
    isStored: async (documentKey: string) => captured.has(documentKey) || stored.has(documentKey),
  });
  // Disco no piso: nenhum anexo é baixado (fica para tentar de novo); os andamentos seguem.
  const downloader = session as unknown as { fetchEventDocument: (...args: unknown[]) => Promise<unknown> };
  const download = downloader.fetchEventDocument.bind(session);
  downloader.fetchEventDocument = async (...args) => {
    if (!(await hasDiskRoom())) { refusal = DISK_FLOOR_MESSAGE; throw new Error(DISK_FLOOR_MESSAGE); }
    return download(...args);
  };
  // Reaproveita a página autenticada pelo cofre — nada de perfil local nem login manual.
  session.context = page.context();
  session.page = page;

  if (!(await session.isAuthenticated())) {
    await onProgress("Abrindo a página inicial do eproc para localizar a pesquisa de processos.");
    await page.goto(target.loginUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => undefined);
    if (!(await session.isAuthenticated())) {
      return { ...base, message: "Login feito, mas não encontrei a caixa de pesquisa de processos do eproc. Teste o login de novo; se persistir, a tela do tribunal mudou." };
    }
  }

  const startedAt = new Date();
  const deadline = Date.now() + TIME_BUDGET_MS;
  let last: LookupResult | null = null;
  for (let round = 1; round <= rounds && Date.now() < deadline; round++) {
    await onProgress(round === 1 ? `Consultando o processo ${kase.number} no ${target.courtCode}/eproc (somente leitura).` : `Rodada ${round}: buscando mais anexos pendentes.`);
    const result = await session.lookup(kase.number, { onProgress: (m: string) => onProgress(m) }) as LookupResult;
    if (result.status !== "succeeded") {
      if (!last) return { ...base, message: result.message ?? "Não foi possível consultar o processo no eproc." };
      await onProgress(`Rodada ${round} interrompida: ${result.message ?? "falha na consulta"}. Mantendo o que já foi capturado.`, "WARN");
      break;
    }
    last = result;
    const savedNow = result.data?.incremental?.documentsSaved?.length ?? 0;
    const state = syncStates.get(stateKey);
    const pendingLeft = Object.values(state?.documents ?? {}).filter((d) => d.status === "pending").length;
    await onProgress(result.message ?? "Consulta concluída.", "SUCCESS");
    if (round === 1 && !state) break; // histórico incompleto: o adaptador não avança o ponto de sincronização
    if (!savedNow || !pendingLeft) break;
  }
  if (!last?.data) return { ...base, message: "A consulta não retornou dados do processo." };

  // 1) Eventos + manifesto no processo escolhido.
  const contract = normalizeProcessSync({
    requestId: `robot_${jobId}_${caseId}`,
    status: "succeeded",
    acceptedAt: startedAt.toISOString(),
    updatedAt: new Date().toISOString(),
    target: { tribunal: target.courtCode, system: "EPROC", degree: target.degree === "2" ? "2º grau" : "1º grau" },
    // Os eventos já trazem a situação final de cada anexo. `documentsUpdated` não tem a chave do anexo e, com dois
    // de mesmo nome no evento, trocaria o hash de um pelo do outro.
    result: last.data.incremental ? { ...last.data, incremental: { ...last.data.incremental, documentsUpdated: [] } } : last.data,
  }) as { sync: { status: "complete" | "partial" | "failed"; counts: { documents: number } }; events: unknown[]; documents: { externalId: string; retrievalStatus: string }[] };
  contract.sync.counts.documents = contract.documents.length;
  // Texto longo do tribunal é cortado nos limites do contrato; senão o processo inteiro seria recusado.
  for (const doc of contract.documents as { label?: string | null }[]) doc.label = doc.label?.slice(0, 300) ?? null;
  for (const event of contract.events as { description?: string | null }[]) event.description = event.description?.slice(0, 30_000) ?? null;

  let receipt: Awaited<ReturnType<typeof ingestCourtSync>>;
  try {
    receipt = await ingestCourtSync(ctx, caseId, contract, { degree: target.degree === "2" ? "2g" : "1g" });
  } catch (error) {
    logger.warn("robot.eproc_case_ingest_failed", { jobId, error: sanitizeError(error) });
    const msg = error instanceof Error ? error.message : "Falha ao gravar os eventos no LegalOS.";
    return { ...base, events: contract.events.length, documents: contract.documents.length, message: `O tribunal respondeu, mas o LegalOS recusou o resultado: ${msg}` };
  }
  await onProgress(`${receipt.insertedEvents} evento(s) novo(s) e ${receipt.updatedEvents} atualizado(s) gravados no processo.`, "SUCCESS");

  // Completa a ficha com o que o tribunal informa — só campos VAZIOS (nunca sobrescreve o que o escritório cadastrou).
  try {
    const meta = (contract as unknown as { process: { class: string | null; courtUnit: string | null; filedAt: string | null; status: string | null } }).process;
    const current = await db.case.findFirst({ where: { id: caseId, organizationId: ctx.organizationId }, select: { title: true, subject: true, courtUnit: true, courtState: true, distributedAt: true, phase: true, court: true, courtSystem: true } });
    if (current) {
      const UF: Record<string, string> = { TJSP: "SP", TJMG: "MG", TJRJ: "RJ", TJRS: "RS", TJSC: "SC" };
      const data: Record<string, unknown> = {};
      if (!current.courtUnit && meta.courtUnit) data.courtUnit = meta.courtUnit.slice(0, 300);
      if (!current.subject && meta.class) data.subject = meta.class.slice(0, 300);
      if (!current.phase && meta.status) data.phase = meta.status.slice(0, 120);
      if (!current.distributedAt && meta.filedAt) data.distributedAt = new Date(meta.filedAt);
      if (!current.courtState && UF[target.courtCode]) data.courtState = UF[target.courtCode];
      if (!current.court) data.court = target.courtCode;
      if (!current.courtSystem) data.courtSystem = "eproc";
      if (/^Processo \d/.test(current.title) && meta.class) data.title = `${meta.class} · ${kase.number}`.slice(0, 300);
      if (Object.keys(data).length) {
        await db.case.update({ where: { id: caseId }, data });
        await onProgress(`Ficha do processo completada com dados do tribunal (${Object.keys(data).join(", ")}).`, "INFO");
      }
    }
  } catch (error) {
    logger.warn("robot.eproc_case_enrich_failed", { jobId, error: sanitizeError(error) });
  }

  // 2) Arquivos capturados nesta execução → documentos do processo, ligados ao evento.
  const state = syncStates.get(stateKey);
  let transferred = 0;
  let failed = 0;
  for (const [documentKey, file] of captured) {
    const entry = state?.documents?.[documentKey];
    try {
      await ingestCourtDocument(ctx, receipt.id, documentKey, await readFile(file));
      transferred += 1;
    } catch (error) {
      failed += 1;
      const msg = (error instanceof Error ? error.message : "Falha ao salvar o documento.").slice(0, 300);
      if (entry) { entry.status = "failed"; entry.lastError = `LegalOS: ${msg}`; }
      if (error instanceof ConflictError || error instanceof ValidationError) refusal ||= msg;
      logger.warn("robot.eproc_case_document_failed", { jobId, error: sanitizeError(error) });
    }
  }
  if (captured.size) await onProgress(`${transferred} documento(s) salvos no processo${failed ? `; ${failed} recusado(s)` : ""}.`, failed ? "WARN" : "SUCCESS");

  // 3) Ponto de sincronização só depois da ingestão.
  if (state) await saveState(ctx.organizationId, caseId, target.key, state);

  const docs = Object.values(state?.documents ?? {});
  const pending = docs.filter((d) => d.status === "pending").length;
  const failedTotal = docs.filter((d) => d.status === "failed" || d.status === "skipped").length;
  const status = contract.sync.status === "complete" && !failed ? "complete" : "partial";
  const notes = [
    refusal ? `Documento não salvo: ${refusal}` : "",
    last.data.completeEventHistory === false ? "A lista de eventos do eproc veio incompleta; confira o processo no tribunal." : "",
  ].filter(Boolean).join(" ");
  const message = status === "complete"
    ? `Sincronizado: ${contract.events.length} evento(s) e todos os ${contract.documents.length} documento(s) no LegalOS.`
    : `Sincronização parcial: ${contract.events.length} evento(s); ${transferred} documento(s) novos salvos agora; ${pending} pendente(s) e ${failedTotal} com falha. ${notes || "Rode de novo para continuar a retrocarga."}`;
  return {
    ...base,
    status,
    events: contract.events.length,
    insertedEvents: receipt.insertedEvents,
    documents: contract.documents.length,
    transferredDocuments: transferred,
    failedDocuments: failedTotal,
    pendingDocuments: pending,
    courtSyncId: receipt.id,
    message,
  };
}
