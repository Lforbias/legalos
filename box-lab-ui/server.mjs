import { statfs } from 'node:fs/promises';
import { freemem, homedir } from 'node:os';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createAdapterRegistry } from './adapters/registry.mjs';
import { dispatchRequest } from './adapters/dispatcher.mjs';
import { mockTjspPjeAdapter } from './adapters/mock-tjsp-pje.mjs';
import { createTjspEprocAdapter } from './adapters/tjsp-eproc.mjs';
import { TjspEprocBrowserSession, TjmgEprocBrowserSession, Trf2EprocBrowserSession } from './adapters/tjsp-eproc-browser-session.mjs';
import { Trf2PdpjBrowserSession, Trf3PdpjBrowserSession } from './adapters/trf2-pdpj-browser-session.mjs';
import { EncryptedFileStore } from './storage/encrypted-file-store.mjs';
import { normalizeProcessSync } from './contracts/normalize-process-sync.mjs';
import { runLegalOSBoxJob as runLegalOSBoxJobFlow } from './job-worker.mjs';

const host = process.env.BOX_LAB_HOST ?? '127.0.0.1';
const port = Number(process.env.BOX_LAB_PORT ?? 4174);
const allowedOrigins = new Set([
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]);
const requests = new Map();
const idempotencyKeys = new Map();
const events = [];
const syncStates = new Map();
const portfolioJobs = new Map();
const executionQueue = [];
const retryTimers = new Map();
const automaticAttemptLimit = 3;
const retryDelayMs = [5_000, 20_000];
const maxBodyBytes = 32 * 1024;
const legalOSHeartbeatHealth = {
  configured: Boolean(process.env.LEGALOS_API_URL?.trim() && process.env.LEGALOS_API_KEY?.trim()),
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastHttpStatus: null,
  lastError: null,
  sessionState: null,
};
let legalOSHeartbeatLastErrorKey = null;
let diagnosticRequested = false;
const autoSyncLegalOS = process.env.BOX_LAB_AUTO_SYNC_LEGALOS === '1';
const legalOSJobWorkerEnabled = process.env.BOX_LAB_JOB_WORKER === '1';
let queueIsProcessing = false;
let legalOSJobWorkerBusy = false;
let legalOSJobPollNotBefore = 0;
let legalOSJobPollFailureCount = 0;
let legalOSJobLastErrorKey = null;
let serverReady = false;
let portfolioMonitorBusy = false;
let persistenceChain = Promise.resolve();
const store = new EncryptedFileStore(process.env.BOX_LAB_DATA_DIR?.trim() || undefined);
const adapterRegistry = createAdapterRegistry();
const configuredAdapters = new Set((process.env.BOX_LAB_ADAPTER ?? '').split(',').map((value) => value.trim()).filter(Boolean));
if (configuredAdapters.has('both')) {
  configuredAdapters.add('tjsp-eproc');
  configuredAdapters.add('tjmg-eproc');
  configuredAdapters.add('trf2-eproc');
}
const trf2PdpjSession = configuredAdapters.has('trf2-pdpj') ? new Trf2PdpjBrowserSession() : null;
const trf3PdpjSession = configuredAdapters.has('trf3-pdpj') ? new Trf3PdpjBrowserSession() : null;
const createSessionOptions = () => ({
  syncStates,
  persist: () => persistState(),
  saveDocument: (documentKey, bytes) => store.saveDocument(documentKey, bytes),
});
const tjspEprocSession = configuredAdapters.has('tjsp-eproc') ? new TjspEprocBrowserSession(createSessionOptions()) : null;
const tjmgEprocSession = configuredAdapters.has('tjmg-eproc') ? new TjmgEprocBrowserSession(createSessionOptions()) : null;
const trf2EprocSession = configuredAdapters.has('trf2-eproc') ? new Trf2EprocBrowserSession(createSessionOptions()) : null;
if (process.env.BOX_LAB_ADAPTER === 'mock') adapterRegistry.register(mockTjspPjeAdapter);
if (tjspEprocSession) adapterRegistry.register(createTjspEprocAdapter(tjspEprocSession));
if (tjmgEprocSession) adapterRegistry.register(createTjspEprocAdapter(tjmgEprocSession, 'TJMG'));
if (trf2EprocSession) adapterRegistry.register(createTjspEprocAdapter(trf2EprocSession, 'TRF2'));
if (trf2PdpjSession) adapterRegistry.register({
  id: 'trf2-pdpj-jusbr-browser-v1',
  kind: 'local-browser-session',
  target: { tribunal: 'TRF2', system: 'PDPJ', environment: 'LIVE_READ_ONLY' },
  operations: ['process.lookup'],
  async execute(request) { return trf2PdpjSession.lookup(request.input.processNumber); },
});
if (trf3PdpjSession) adapterRegistry.register({
  id: 'trf3-pdpj-jusbr-browser-v1',
  kind: 'local-browser-session',
  target: { tribunal: 'TRF3', system: 'PDPJ', environment: 'LIVE_READ_ONLY' },
  operations: ['process.lookup'],
  async execute(request) { return trf3PdpjSession.lookup(request.input.processNumber); },
});

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sendJson(response, status, body, origin) {
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
  }
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

function errorBody(code, message, details = []) {
  return { error: { code, message, details } };
}

function hasSecretField(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) =>
    /(password|certificate|private.?key|access.?token|secret|credential)/i.test(key)
    || hasSecretField(child));
}

function validateRequest(payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ['O corpo deve ser um objeto JSON.'];
  }
  if (payload.schemaVersion !== '1.0') errors.push('schemaVersion deve ser "1.0".');
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.length < 8 || payload.idempotencyKey.length > 128) {
    errors.push('idempotencyKey deve ter entre 8 e 128 caracteres.');
  }
  const allowedTopLevel = new Set(['schemaVersion', 'idempotencyKey', 'requestedAt', 'actor', 'target', 'operation', 'input', 'options']);
  if (Object.keys(payload).some((key) => !allowedTopLevel.has(key))) errors.push('O pedido contém campos não previstos pelo contrato.');
  if (payload.requestedAt !== undefined && (typeof payload.requestedAt !== 'string' || Number.isNaN(Date.parse(payload.requestedAt)))) {
    errors.push('requestedAt deve ser uma data ISO 8601 válida.');
  }
  if (payload.actor !== undefined && (!payload.actor || typeof payload.actor !== 'object' || Array.isArray(payload.actor)
    || payload.actor.type !== 'human' || typeof payload.actor.id !== 'string' || payload.actor.id.length > 100
    || Object.keys(payload.actor).some((key) => !['type', 'id'].includes(key)))) {
    errors.push('actor, quando informado, deve conter type "human" e um id de até 100 caracteres.');
  }
  const supportedTarget = (payload.target?.tribunal === 'TJSP'
    && ((payload.target.system === 'PJE' && payload.target.environment === 'SIMULACAO')
      || (payload.target.system === 'EPROC' && payload.target.environment === 'LIVE_READ_ONLY')))
      || (['TJMG', 'TRF2'].includes(payload.target?.tribunal) && payload.target.system === 'EPROC' && payload.target.environment === 'LIVE_READ_ONLY')
      || (['TRF2', 'TRF3'].includes(payload.target?.tribunal) && payload.target.system === 'PDPJ' && payload.target.environment === 'LIVE_READ_ONLY');
  if (!payload.target || typeof payload.target !== 'object' || Array.isArray(payload.target)
    || !supportedTarget
    || Object.keys(payload.target).some((key) => !['tribunal', 'system', 'environment'].includes(key))) {
    errors.push('Destinos aceitos: TJSP/PJE/SIMULACAO, TJSP/EPROC/LIVE_READ_ONLY, TJMG/EPROC/LIVE_READ_ONLY, TRF2/EPROC/LIVE_READ_ONLY, TRF2/PDPJ/LIVE_READ_ONLY ou TRF3/PDPJ/LIVE_READ_ONLY.');
  }
  if (payload.operation !== 'process.lookup') errors.push('operation aceito nesta versão: process.lookup.');
  const processNumber = payload.input?.processNumber;
  const digits = typeof processNumber === 'string' && /^[\d.\-/\s]+$/.test(processNumber) ? processNumber.replace(/\D/g, '') : '';
  if (digits.length !== 20) errors.push('input.processNumber deve conter os 20 dígitos do número CNJ.');
  if (!payload.input || typeof payload.input !== 'object' || Array.isArray(payload.input)
    || Object.keys(payload.input).some((key) => key !== 'processNumber')) errors.push('input só pode conter processNumber.');
  if (payload.options !== undefined && (!payload.options || typeof payload.options !== 'object' || Array.isArray(payload.options)
    || payload.options.mode !== 'read_only' || Object.keys(payload.options).some((key) => key !== 'mode'))) {
    errors.push('options aceito: { mode: "read_only" }.');
  }
  if (hasSecretField(payload)) errors.push('Não envie certificado, senha, token ou chave privada no pedido.');
  return errors;
}

function addEvent(type, record, details = {}) {
  events.unshift({
    eventId: `boxevt_${randomUUID()}`,
    type,
    requestId: record.receipt.requestId,
    occurredAt: new Date().toISOString(),
    target: record.receipt.target,
    operation: record.receipt.operation,
    ...details,
  });
}

function snapshotState() {
  return {
    records: new Map([...requests.entries()].map(([id, record]) => [id, {
      ...record,
      receipt: { ...record.receipt },
      current: { ...record.current },
      payload: structuredClone(record.payload),
    }])),
    idempotencyKeys: new Map(idempotencyKeys),
    events: events.map((event) => ({ ...event })),
    syncStates: new Map([...syncStates.entries()].map(([key, value]) => [key, structuredClone(value)])),
    portfolioJobs: new Map([...portfolioJobs.entries()].map(([key, value]) => [key, structuredClone(value)])),
  };
}

function persistState() {
  persistenceChain = persistenceChain.catch(() => {}).then(() => store.save(snapshotState()));
  return persistenceChain;
}

function enqueueReady(record) {
  if (record.current.status !== 'queued' || executionQueue.some((item) => item.receipt.requestId === record.receipt.requestId)) return;
  executionQueue.push(record);
}

function armRetry(record) {
  if (!serverReady || record.current.status !== 'queued' || !record.current.nextAttemptAt) return;
  const requestId = record.receipt.requestId;
  clearTimeout(retryTimers.get(requestId));
  const delay = Math.max(0, Date.parse(record.current.nextAttemptAt) - Date.now());
  const timer = setTimeout(() => {
    retryTimers.delete(requestId);
    if (record.current.status !== 'queued') return;
    enqueueReady(record);
    void processQueue();
  }, delay);
  timer.unref?.();
  retryTimers.set(requestId, timer);
}

function activatePersistedQueue() {
  serverReady = true;
  for (const record of requests.values()) {
    if (record.current.status !== 'queued') continue;
    if (record.current.nextAttemptAt && Date.parse(record.current.nextAttemptAt) > Date.now()) armRetry(record);
    else enqueueReady(record);
  }
  queueMicrotask(() => { void processQueue(); });
}

async function restoreState() {
  const state = await store.initialize();
  for (const record of state.records) requests.set(record.requestId, record);
  for (const [keyHash, requestId] of state.idempotencyKeys) idempotencyKeys.set(keyHash, requestId);
  events.push(...state.events);
  for (const [processKey, syncState] of state.syncStates ?? []) syncStates.set(processKey, syncState);
  for (const [jobId, job] of state.portfolioJobs ?? []) portfolioJobs.set(jobId, job);
  let changed = Boolean(state.needsEncryptionMigration);
  for (const syncState of syncStates.values()) {
    if (syncState.monitor?.running) {
      syncState.monitor.running = false;
      syncState.monitor.lastStatus = 'interrupted';
      syncState.monitor.lastError = 'A API reiniciou durante o ciclo; a consulta será retomada no próximo horário.';
      syncState.monitor.nextRunAt = new Date().toISOString();
      changed = true;
    }
  }

  // Seed forward-only cursors from prior successful lookups so the first
  // incremental run does not backfill documents already present in history.
  for (const record of requests.values()) {
    const result = record.current.result;
    if (record.current.status !== 'succeeded' || !['TJSP eproc', 'TJMG eproc', 'TRF2 eproc'].includes(result?.source) || !result.processNumber) continue;
    const tribunal = result.source.split(' ')[0];
    const processDigits = result.processNumber.replace(/\D/g, '');
    const processKey = tribunal === 'TJSP' ? processDigits : `${tribunal}:${processDigits}`;
    if (syncStates.has(processKey)) continue;
    const highestEvent = Math.max(0, ...(result.events ?? []).map((event) => Number(event.number) || 0));
    if (!highestEvent) continue;
    const now = new Date().toISOString();
    syncStates.set(processKey, {
      processNumber: result.processNumber,
      initializedAt: now,
      lastCheckedAt: result.retrievedAt ?? now,
      baselineEventNumber: highestEvent,
      lastSeenEventNumber: highestEvent,
      baselineSource: 'previous_successful_lookup',
      events: {},
      documents: {},
    });
    changed = true;
  }
  for (const record of requests.values()) {
    if (record.current.status === 'queued') {
      if (!record.current.nextAttemptAt || Date.parse(record.current.nextAttemptAt) <= Date.now()) executionQueue.push(record);
    }
    if (record.current.status === 'running') {
      record.current.updatedAt = new Date().toISOString();
      if ((record.current.attempts ?? 1) < automaticAttemptLimit) {
        record.current.status = 'queued';
        const delay = retryDelayMs[Math.min(Math.max((record.current.attempts ?? 1) - 1, 0), retryDelayMs.length - 1)];
        record.current.nextAttemptAt = new Date(Date.now() + delay).toISOString();
        record.current.message = `A API reiniciou durante a tentativa ${record.current.attempts ?? 1}; consulta somente de leitura agendada para nova tentativa.`;
        addEvent('request.retry_scheduled', record, { reason: 'SERVER_RESTARTED_DURING_EXECUTION', attempt: record.current.attempts ?? 1, nextAttemptAt: record.current.nextAttemptAt });
        if (record.current.portfolioJobId) {
          const job = portfolioJobs.get(record.current.portfolioJobId);
          const processState = job?.processStates?.[record.current.portfolioProcessNumber];
          if (processState) processState.status = 'queued';
        }
      } else {
        record.current.status = 'failed';
        record.current.blockedReason = 'SERVER_RESTARTED_DURING_EXECUTION';
        record.current.message = 'A API reiniciou durante a última tentativa. O limite automático foi atingido; revise o pedido antes de tentar novamente.';
        addEvent('request.failed', record, { reason: 'SERVER_RESTARTED_DURING_EXECUTION' });
        if (record.current.portfolioJobId) {
          const job = portfolioJobs.get(record.current.portfolioJobId);
          const processState = job?.processStates?.[record.current.portfolioProcessNumber];
          if (processState) { processState.status = 'failed'; processState.lastRequestId = record.receipt.requestId; processState.error = record.current.message; }
        }
      }
      changed = true;
    }
  }
  for (const job of portfolioJobs.values()) {
    if (job.status !== 'running') continue;
    for (const [processNumber, processState] of Object.entries(job.processStates ?? {})) {
      if (!['queued', 'backfill', 'running'].includes(processState.status)) continue;
      const alreadyQueued = [...requests.values()].some((record) => record.current.portfolioJobId === job.jobId
        && record.current.portfolioProcessNumber === processNumber
        && ['queued', 'running'].includes(record.current.status));
      if (!alreadyQueued) {
        executionQueue.push(enqueuePortfolioCase(job, { processNumber }));
        changed = true;
      }
    }
    const states = Object.values(job.processStates ?? {});
    job.completed = states.filter((item) => ['succeeded', 'partial', 'failed', 'transfer_failed', 'awaiting_human', 'interrupted'].includes(item.status)).length;
    job.succeeded = states.filter((item) => ['succeeded', 'partial'].includes(item.status)).length;
    job.failed = states.filter((item) => ['failed', 'transfer_failed', 'awaiting_human', 'interrupted'].includes(item.status)).length;
    if (job.completed >= job.total) {
      job.status = job.failed ? (job.succeeded ? 'partial' : 'failed') : 'completed';
      job.completedAt ??= new Date().toISOString();
      changed = true;
    }
  }
  if (changed) await persistState();
}

async function processQueue() {
  if (queueIsProcessing) return;
  queueIsProcessing = true;
  try {
    while (executionQueue.length) {
      const record = executionQueue.shift();
      if (record.current.status !== 'queued') continue;
      const previousAttempts = record.current.attempts ?? 0;
      const previousTotalAttempts = record.current.totalAttempts;
      const previousNextAttemptAt = record.current.nextAttemptAt ?? null;
      const portfolioJob = record.current.portfolioJobId ? portfolioJobs.get(record.current.portfolioJobId) : null;
      const portfolioProcessState = portfolioJob?.processStates?.[record.current.portfolioProcessNumber] ?? null;
      const previousPortfolioProcessState = portfolioProcessState ? structuredClone(portfolioProcessState) : null;
      record.current.status = 'running';
      record.current.attempts = previousAttempts + 1;
      record.current.totalAttempts = (record.current.totalAttempts ?? previousAttempts) + 1;
      record.current.maxAttempts = automaticAttemptLimit;
      record.current.nextAttemptAt = null;
      record.current.retryable = false;
      delete record.current.blockedReason;
      record.current.updatedAt = new Date().toISOString();
      addEvent('request.running', record, { attempt: record.current.attempts, maxAttempts: automaticAttemptLimit });
      if (portfolioProcessState) {
        portfolioProcessState.status = 'running';
        portfolioProcessState.currentAttempt = record.current.totalAttempts;
        delete portfolioProcessState.nextAttemptAt;
      }
      try {
        await persistState();
      } catch (error) {
        record.current.status = 'queued';
        record.current.attempts = previousAttempts;
        if (previousTotalAttempts === undefined) delete record.current.totalAttempts;
        else record.current.totalAttempts = previousTotalAttempts;
        record.current.nextAttemptAt = previousNextAttemptAt;
        record.current.updatedAt = new Date().toISOString();
        if (portfolioJob && previousPortfolioProcessState) portfolioJob.processStates[record.current.portfolioProcessNumber] = previousPortfolioProcessState;
        const runningEvent = events.findIndex((event) => event.requestId === record.receipt.requestId && event.type === 'request.running');
        if (runningEvent >= 0) events.splice(runningEvent, 1);
        console.error(`Box Lab não conseguiu persistir o início do pedido ${record.receipt.requestId}: ${error.message}`);
        executionQueue.unshift(record);
        break;
      }
      const result = await dispatchRequest(record, adapterRegistry, async (message) => {
        record.current.message = message;
        record.current.updatedAt = new Date().toISOString();
        addEvent('request.progress', record, { message });
        try { await persistState(); }
        catch (error) { console.error(`Box Lab não conseguiu persistir o progresso do pedido ${record.receipt.requestId}: ${error.message}`); }
      });
      record.current.status = result.status;
      record.current.updatedAt = new Date().toISOString();
      record.current.message = result.message;
      if (result.reason) record.current.blockedReason = result.reason;
      record.current.retryable = result.retryable === true;
      if (result.adapterId) record.current.adapterId = result.adapterId;
      if (result.adapterKind) record.current.adapterKind = result.adapterKind;
      if (result.data) record.current.result = result.data;
      if (result.retryable && record.current.attempts < automaticAttemptLimit) {
        const delay = retryDelayMs[Math.min(record.current.attempts - 1, retryDelayMs.length - 1)];
        record.current.status = 'queued';
        record.current.nextAttemptAt = new Date(Date.now() + delay).toISOString();
        record.current.message = `Falha transitória. Tentativa ${record.current.attempts}/${automaticAttemptLimit}; nova tentativa em ${Math.ceil(delay / 1000)} segundos.`;
        addEvent('request.retry_scheduled', record, { attempt: record.current.attempts, maxAttempts: automaticAttemptLimit, nextAttemptAt: record.current.nextAttemptAt });
        if (record.current.portfolioJobId) {
          const job = portfolioJobs.get(record.current.portfolioJobId);
          const processState = job?.processStates?.[record.current.portfolioProcessNumber];
          if (processState) { processState.status = 'queued'; processState.nextAttemptAt = record.current.nextAttemptAt; }
        }
        try {
          await persistState();
          armRetry(record);
          continue;
        } catch (error) {
          record.current.status = 'failed';
          record.current.nextAttemptAt = null;
          record.current.message = 'A falha foi detectada, mas não foi possível gravar a retentativa com segurança. Revise o armazenamento local antes de reenviar.';
          addEvent('request.failed', record, { reason: 'RETRY_STATE_PERSIST_FAILED' });
          console.error(`Box Lab não conseguiu persistir a retentativa do pedido ${record.receipt.requestId}: ${error.message}`);
        }
      }
      record.current.nextAttemptAt = null;
      record.current.retryable = false;
      addEvent(`request.${result.status}`, record, result.reason ? { reason: result.reason } : {});
      // C1 bridge: a completed read-only query is delivered automatically to the
      // tenant bound to LEGALOS_API_KEY. Portfolio jobs already transfer in
      // settlePortfolioRequest, so avoid sending the same receipt twice here.
      if (autoSyncLegalOS && !record.current.portfolioJobId
        && record.current.status === 'succeeded' && record.current.result?.readOnly === true) {
        record.current.legalosTransfer = { status: 'running', startedAt: new Date().toISOString() };
        try {
          await persistState();
          const transferred = await transferResultToLegalOS(record, record.current.legalOSCaseId ?? null);
          const failedDocuments = (transferred.documents ?? []).filter((item) => item.status === 'failed').length;
          record.current.legalosTransfer = {
            status: failedDocuments ? 'partial' : 'succeeded',
            completedAt: new Date().toISOString(),
            insertedEvents: transferred.insertedEvents ?? 0,
            updatedEvents: transferred.updatedEvents ?? 0,
            transferredDocuments: transferred.transferredDocuments ?? 0,
            failedDocuments,
          };
          addEvent('legalos.transfer_completed', record, record.current.legalosTransfer);
        } catch (error) {
          record.current.legalosTransfer = {
            status: 'failed',
            completedAt: new Date().toISOString(),
            message: String(error.message ?? error).replace(/\b(token|password|senha|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]').slice(0, 500),
          };
          addEvent('legalos.transfer_failed', record, { message: record.current.legalosTransfer.message });
        }
      }
      if (record.current.portfolioJobId) {
        try { await settlePortfolioRequest(record); }
        catch (error) { console.error(`Falha ao atualizar carga de carteira ${record.current.portfolioJobId}: ${error.message}`); }
      }
      try {
        await persistState();
      } catch (error) {
        console.error(`Box Lab não conseguiu persistir o resultado do pedido ${record.receipt.requestId}: ${error.message}`);
      }
    }
  } finally {
    queueIsProcessing = false;
  }
}

async function manuallyRetryRequest(record) {
  if (record.current.portfolioJobId) {
    const error = new Error('Pedidos de sincronização de carteira devem ser retomados pelo job da carteira.');
    error.statusCode = 409; error.code = 'PORTFOLIO_RETRY_REQUIRED'; throw error;
  }
  if (!['failed', 'interrupted', 'waiting_adapter'].includes(record.current.status)) {
    const error = new Error('Só é possível retentar pedidos falhos, interrompidos ou aguardando adaptador.');
    error.statusCode = 409; error.code = 'REQUEST_NOT_RETRYABLE'; throw error;
  }
  const previous = structuredClone(record.current);
  record.current.status = 'queued';
  record.current.attempts = 0;
  record.current.nextAttemptAt = null;
  record.current.retryable = false;
  record.current.manualRetryCount = (record.current.manualRetryCount ?? 0) + 1;
  record.current.updatedAt = new Date().toISOString();
  record.current.message = 'Pedido recolocado na fila manualmente; a execução somente de leitura será repetida.';
  delete record.current.result;
  delete record.current.blockedReason;
  addEvent('request.requeued', record, { manualRetryCount: record.current.manualRetryCount });
  try { await persistState(); }
  catch {
    record.current = previous;
    const eventIndex = events.findIndex((event) => event.requestId === record.receipt.requestId && event.type === 'request.requeued');
    if (eventIndex >= 0) events.splice(eventIndex, 1);
    const failure = new Error('Não foi possível gravar a nova tentativa no armazenamento local.');
    failure.statusCode = 503; failure.code = 'STORE_UNAVAILABLE'; throw failure;
  }
  enqueueReady(record);
  queueMicrotask(() => { void processQueue(); });
  return record.current;
}

await restoreState();

async function loadInstallationId() {
  const path = join(store.directory, 'installation-id');
  try {
    const existing = (await readFile(path, 'utf8')).trim();
    if (/^[0-9a-f-]{36}$/i.test(existing)) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const id = randomUUID();
  try { await writeFile(path, `${id}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return (await readFile(path, 'utf8')).trim();
  }
  return id;
}

const installationId = await loadInstallationId();
const lastSyncAt = () => {
  const dates = [...syncStates.values()].flatMap((state) => [state.monitor?.lastSyncedAt, state.lastSuccessfulRequestAt, state.lastCheckedAt]).filter((value) => value && Number.isFinite(Date.parse(value)));
  return dates.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
};
async function sendLegalOSHeartbeat() {
  const legalosUrl = process.env.LEGALOS_API_URL?.trim();
  const AGENT_VERSION = '2.1.0';
  // exames fixos, só passa/não passa: nenhum dado do computador sai daqui
  const machineChecks = async (server) => {
    const checks = [{ id: 'node', ok: Number(process.versions.node.split('.')[0]) >= 20 }, { id: 'memoria', ok: freemem() > 500 * 1024 * 1024 }];
    try { const disk = await statfs(homedir()); checks.push({ id: 'disco', ok: disk.bavail * disk.bsize > 2 * 1024 ** 3 }); } catch { /* sem a informação, o exame não aparece */ }
    try {
      const date = (await fetch(new URL('/api/health', server), { signal: AbortSignal.timeout(5_000) })).headers.get('date');
      if (date) checks.push({ id: 'relogio', ok: Math.abs(Date.parse(date) - Date.now()) < 2 * 60_000 });
    } catch { /* idem */ }
    return checks;
  };
  // coleta fixa, sem caminhos, nomes de arquivo ou conteúdo
  const machineDiagnostic = async () => {
    let freeDiskGb = null;
    try { const d = await statfs(homedir()); freeDiskGb = Math.round((d.bavail * d.bsize) / 1024 ** 3); } catch { /* sem a informação */ }
    return { node: process.versions.node, platform: `${process.platform} ${process.arch}`, uptimeHours: Math.round(process.uptime() / 3600), freeMemoryMb: Math.round(freemem() / 1024 ** 2), freeDiskGb, lastError: legalOSHeartbeatLastErrorKey?.slice(0, 200) ?? null };
  };
  const legalosKey = process.env.LEGALOS_API_KEY?.trim();
  legalOSHeartbeatHealth.lastAttemptAt = new Date().toISOString();
  if (!legalosUrl || !legalosKey) {
    legalOSHeartbeatHealth.configured = false;
    legalOSHeartbeatHealth.lastError = 'Configuração LEGALOS_API_URL/LEGALOS_API_KEY ausente.';
    return;
  }
  try {
    const sessions = await Promise.all([tjspEprocSession, tjmgEprocSession, trf2EprocSession, trf2PdpjSession, trf3PdpjSession].filter(Boolean).map(async (session) => {
      try { return (await session.status()).state; } catch { return 'unknown'; }
    }));
    const sessionState = sessions.includes('authenticated') ? 'authenticated'
      : sessions.some((state) => ['login_required', 'page_not_recognized'].includes(state)) ? 'reauth_required'
        : sessions.length === 0 ? 'disabled'
          : sessions.includes('unknown') ? 'unknown' : 'closed';
    legalOSHeartbeatHealth.configured = true;
    legalOSHeartbeatHealth.sessionState = sessionState;
    const base = new URL(legalosUrl);
    const response = await fetch(new URL('/api/box-lab/heartbeat', base), {
      method: 'POST', headers: { authorization: `Bearer ${legalosKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        installationId, label: process.env.BOX_LAB_INSTANCE_LABEL?.trim().slice(0, 80) || `Box Lab · ${hostname()}`,
        adapters: [...configuredAdapters].sort(), sessionState, version: AGENT_VERSION, checks: await machineChecks(base), ...(diagnosticRequested ? { diagnostic: await machineDiagnostic() } : {}), automaticTransfer: autoSyncLegalOS, lastSyncAt: lastSyncAt(),
      }), redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    legalOSHeartbeatHealth.lastHttpStatus = response.status;
    if (!response.ok) {
      const body = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 240);
      legalOSHeartbeatHealth.lastError = body || `LegalOS respondeu HTTP ${response.status}.`;
      const errorKey = `HTTP ${response.status}:${legalOSHeartbeatHealth.lastError}`;
      if (errorKey !== legalOSHeartbeatLastErrorKey) {
        console.warn(`Heartbeat do Box Lab recusado pelo LegalOS (HTTP ${response.status}): ${legalOSHeartbeatHealth.lastError}`);
      }
      legalOSHeartbeatLastErrorKey = errorKey;
      return;
    }
    diagnosticRequested = (await response.json().catch(() => ({}))).collect === true;
    if (legalOSHeartbeatLastErrorKey) console.info('Heartbeat do Box Lab restabelecido.');
    legalOSHeartbeatLastErrorKey = null;
    legalOSHeartbeatHealth.lastSuccessAt = new Date().toISOString();
    legalOSHeartbeatHealth.lastError = null;
  } catch (error) {
    legalOSHeartbeatHealth.lastHttpStatus = null;
    legalOSHeartbeatHealth.lastError = error?.name ?? 'erro de rede';
    const message = String(error?.message ?? '').replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .replace(/\b(token|password|senha|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
      .replace(/(https?:\/\/[^?\s]+)\?[^\s]+/gi, '$1?[REDACTED]')
      .replace(/\s+/g, ' ').slice(0, 180);
    const errorKey = `${legalOSHeartbeatHealth.lastError}:${message}`;
    if (errorKey !== legalOSHeartbeatLastErrorKey) {
      console.warn(`Heartbeat do Box Lab não entregue ao LegalOS (${legalOSHeartbeatHealth.lastError})${message ? `: ${message}` : ''}.`);
    }
    legalOSHeartbeatLastErrorKey = errorKey;
  }
}
void sendLegalOSHeartbeat();
const heartbeatTimer = setInterval(() => { void sendLegalOSHeartbeat(); }, 60_000);
heartbeatTimer.unref?.();
if (legalOSJobWorkerEnabled) {
  const legalOSJobPollTimer = setInterval(() => { void pollLegalOSBoxJobs(); }, 4_000);
  legalOSJobPollTimer.unref?.();
  void pollLegalOSBoxJobs();
}

function tjspProcessKey(result) {
  if (result?.source !== 'TJSP eproc' || typeof result.processNumber !== 'string') return null;
  return result.processNumber.replace(/\D/g, '');
}

async function transferResultToLegalOS(record, requestedCaseId = null) {
  const legalosUrl = process.env.LEGALOS_API_URL?.trim();
  const legalosKey = process.env.LEGALOS_API_KEY?.trim();
  if (!legalosUrl || !legalosKey) throw Object.assign(new Error('Configure LEGALOS_API_URL e LEGALOS_API_KEY no ambiente local do Box Lab.'), { statusCode: 503, code: 'LEGALOS_NOT_CONFIGURED' });
  const base = new URL(legalosUrl);
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) throw Object.assign(new Error('Use HTTPS para LegalOS remoto; HTTP só é aceito em localhost.'), { statusCode: 422, code: 'LEGALOS_URL_INVALID' });
  if (record.current.status !== 'succeeded' || record.current.result?.readOnly !== true) throw Object.assign(new Error('Só é possível sincronizar uma consulta concluída e somente leitura.'), { statusCode: 409, code: 'RESULT_NOT_READY' });
  const normalized = normalizeProcessSync(record.current);
  const authorization = `Bearer ${legalosKey}`;
  const fetchOptions = () => ({ redirect: 'error', signal: AbortSignal.timeout(30_000) });
  const importResponse = await fetch(new URL('/api/court-sync/import', base), {
    ...fetchOptions(), method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ ...(requestedCaseId ? { caseId: requestedCaseId } : {}), result: normalized }),
  });
  const importBody = await importResponse.json().catch(() => ({}));
  if (!importResponse.ok) throw Object.assign(new Error(importBody.error ?? `LegalOS respondeu HTTP ${importResponse.status}.`), { statusCode: importResponse.status, code: 'LEGALOS_IMPORT_FAILED' });

  const processKey = tjspProcessKey(record.current.result);
  const syncState = processKey ? syncStates.get(processKey) : null;
  if (syncState && !syncState.legalosDocuments) syncState.legalosDocuments = {};
  const documents = [];
  for (const document of normalized.documents) {
    if (document.retrievalStatus !== 'downloaded') continue;
    try {
      const bytes = await store.readDocument(document.externalId);
      if (!bytes) throw new Error('O arquivo não foi encontrado no armazenamento local do Box Lab.');
      const sha256 = hash(bytes);
      const previous = syncState?.legalosDocuments?.[document.externalId];
      if (previous?.status === 'stored' && previous.sha256 === sha256) {
        documents.push({ externalId: document.externalId, status: 'already_stored', documentId: previous.documentId });
        continue;
      }
      const form = new FormData();
      form.set('externalDocumentId', document.externalId);
      form.set('file', new Blob([bytes], { type: document.mediaType ?? 'application/octet-stream' }), document.fileName);
      const uploadResponse = await fetch(new URL(`/api/court-sync/${encodeURIComponent(importBody.id)}/documents`, base), {
        ...fetchOptions(), method: 'POST', headers: { authorization }, body: form,
      });
      const uploadBody = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok) throw new Error(uploadBody.error ?? `LegalOS respondeu HTTP ${uploadResponse.status}.`);
      documents.push({ externalId: document.externalId, status: 'stored', documentId: uploadBody.documentId });
      if (syncState) {
        syncState.legalosDocuments[document.externalId] = { sha256, status: 'stored', documentId: uploadBody.documentId, transferredAt: new Date().toISOString() };
        await persistState();
      }
    } catch (error) {
      documents.push({ externalId: document.externalId, status: 'failed', message: String(error.message ?? error).slice(0, 500) });
    }
    await new Promise((resolve) => setTimeout(resolve, 2_100));
  }
  if (syncState) await persistState();
  const transferredDocuments = documents.filter((item) => ['stored', 'already_stored'].includes(item.status)).length;
  return { ...importBody, transferredDocuments, documents };
}

async function matchLegalOSCases(processNumbers, { createMissing = false } = {}) {
  const legalosUrl = process.env.LEGALOS_API_URL?.trim();
  const legalosKey = process.env.LEGALOS_API_KEY?.trim();
  if (!legalosUrl || !legalosKey) throw new Error('Configure LEGALOS_API_URL e LEGALOS_API_KEY no ambiente local do Box Lab.');
  const base = new URL(legalosUrl);
  if (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Use HTTPS para LegalOS remoto; HTTP só é aceito em localhost.');
  const matched = [];
  const created = [];
  const unmatched = [];
  const ambiguous = [];
  const unavailable = [];
  const creationFailed = [];
  // Smaller batches keep automatic LegalOS registration within ordinary API request limits.
  for (let offset = 0; offset < processNumbers.length; offset += 50) {
    const response = await fetch(new URL('/api/court-sync/match-processes', base), {
      method: 'POST', headers: { authorization: `Bearer ${legalosKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ processNumbers: processNumbers.slice(offset, offset + 50), createMissing }),
      redirect: 'error', signal: AbortSignal.timeout(60_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? `LegalOS respondeu HTTP ${response.status} ao comparar processos.`);
    matched.push(...(body.matched ?? []));
    created.push(...(body.created ?? []));
    unmatched.push(...(body.unmatched ?? []));
    ambiguous.push(...(body.ambiguous ?? []));
    unavailable.push(...(body.unavailable ?? []));
    creationFailed.push(...(body.creationFailed ?? []));
  }
  return { matched: [...matched, ...created], created, unmatched, ambiguous, unavailable, creationFailed };
}

function enqueuePortfolioCase(job, match) {
  const idempotencyKey = `portfolio-${randomUUID()}`;
  const payload = {
    schemaVersion: '1.0', idempotencyKey, requestedAt: new Date().toISOString(),
    actor: { type: 'human', id: 'local-portfolio-sync' },
    target: { tribunal: 'TJSP', system: 'EPROC', environment: 'LIVE_READ_ONLY' },
    operation: 'process.lookup', input: { processNumber: match.processNumber }, options: { mode: 'read_only' },
  };
  const acceptedAt = new Date().toISOString();
  const requestId = `boxreq_${randomUUID()}`;
  const receipt = { apiVersion: '1.0', requestId, status: 'queued', acceptedAt, message: 'Consulta somente de leitura enfileirada pela sincronização da carteira.', target: payload.target, operation: payload.operation, links: { self: `/api/v1/box/requests/${requestId}` } };
  const record = {
    payloadFingerprint: hash(JSON.stringify({ schemaVersion: payload.schemaVersion, target: payload.target, operation: payload.operation, input: payload.input, options: payload.options })),
    receipt,
    current: { ...receipt, status: 'queued', updatedAt: acceptedAt, attempts: 0, totalAttempts: 0, maxAttempts: automaticAttemptLimit, portfolioJobId: job.jobId, portfolioProcessNumber: match.processNumber },
    payload,
  };
  requests.set(requestId, record);
  idempotencyKeys.set(hash(idempotencyKey), requestId);
  addEvent('request.accepted', record, { processNumber: match.processNumber, portfolioJobId: job.jobId });
  addEvent('request.queued', record, { processNumber: match.processNumber, portfolioJobId: job.jobId });
  return record;
}

async function settlePortfolioRequest(record) {
  const job = portfolioJobs.get(record.current.portfolioJobId);
  if (!job) return;
  const outcome = { processNumber: record.payload.input.processNumber, requestId: record.receipt.requestId, status: record.current.status, attempts: record.current.totalAttempts ?? record.current.attempts ?? 1, transferredDocuments: 0, insertedEvents: 0, error: null };
  const processState = job.processStates?.[outcome.processNumber] ?? { attempts: 0, status: 'running' };
  const previousPendingDocuments = processState.pendingDocuments;
  processState.attempts += record.current.totalAttempts ?? record.current.attempts ?? 1;
  if (record.current.status === 'succeeded' && record.current.result?.readOnly === true) {
    try {
      const imported = await transferResultToLegalOS(record);
      outcome.transferredDocuments = imported.transferredDocuments ?? 0;
      outcome.insertedEvents = imported.insertedEvents ?? 0;
      outcome.updatedEvents = imported.updatedEvents ?? 0;
      outcome.failedDocuments = imported.documents.filter((document) => document.status === 'failed').length;
      const processKey = tjspProcessKey(record.current.result);
      const syncState = processKey ? syncStates.get(processKey) : null;
      const manifest = normalizeProcessSync(record.current);
      const pendingDocuments = manifest.documents.filter((document) => ['pending', 'failed'].includes(document.retrievalStatus)).length;
      const savedThisAttempt = record.current.result.incremental?.documentsSaved?.length ?? 0;
      const historicalBackfillIncomplete = record.current.result.incremental?.historicalBackfillComplete === false;
      const madeProgress = savedThisAttempt > 0 || previousPendingDocuments == null || pendingDocuments < previousPendingDocuments;
      const noProgress = !madeProgress ? (processState.noProgress ?? 0) + 1 : 0;
      processState.pendingDocuments = pendingDocuments;
      processState.noProgress = noProgress;
      outcome.pendingDocuments = pendingDocuments;
      const needsMoreDocumentWork = historicalBackfillIncomplete || pendingDocuments > 0;
      const shouldRetry = needsMoreDocumentWork && processState.attempts < 60 && noProgress < 3;
      outcome.status = outcome.failedDocuments || pendingDocuments || record.current.result.completeEventHistory !== true || historicalBackfillIncomplete ? 'partial' : 'succeeded';
      if (shouldRetry) {
        processState.status = 'backfill';
        job.processStates[outcome.processNumber] = processState;
        job.results.push(outcome);
        executionQueue.push(enqueuePortfolioCase(job, { processNumber: outcome.processNumber }));
        await persistState();
        return;
      }
      if (syncState && job.monitorIntervalMinutes) {
        const now = new Date();
        syncState.monitor = {
          enabled: true, running: false, intervalMinutes: job.monitorIntervalMinutes,
          createdAt: now.toISOString(), lastStatus: outcome.failedDocuments ? 'partial' : 'succeeded',
          lastSyncedAt: now.toISOString(), lastRequestId: record.receipt.requestId,
          lastError: outcome.failedDocuments || pendingDocuments ? `${outcome.failedDocuments ?? 0} envio(s) e ${pendingDocuments} captura(s) de documento(s) pendente(s) para nova tentativa.` : null,
          nextRunAt: new Date(now.getTime() + job.monitorIntervalMinutes * 60_000).toISOString(),
        };
      }
    } catch (error) {
      outcome.status = 'transfer_failed';
      outcome.error = String(error.message ?? error).slice(0, 500);
    }
  } else {
    outcome.error = record.current.message ?? `Consulta terminou com status ${record.current.status}.`;
  }
  processState.status = outcome.status;
  processState.lastRequestId = outcome.requestId;
  processState.error = outcome.error;
  job.processStates[outcome.processNumber] = processState;
  job.results.push(outcome);
  const states = Object.values(job.processStates);
  job.completed = states.filter((item) => ['succeeded', 'partial', 'failed', 'transfer_failed', 'awaiting_human', 'interrupted'].includes(item.status)).length;
  job.succeeded = states.filter((item) => ['succeeded', 'partial'].includes(item.status)).length;
  job.failed = states.filter((item) => ['failed', 'transfer_failed', 'awaiting_human', 'interrupted'].includes(item.status)).length;
  if (job.completed >= job.total) job.status = job.failed ? (job.succeeded ? 'partial' : 'failed') : 'completed';
  await persistState();
}

async function waitForRequest(record) {
  while (['queued', 'running'].includes(record.current.status)) await new Promise((resolve) => setTimeout(resolve, 500));
  return record.current;
}

async function runMonitor(state) {
  const monitor = state.monitor;
  if (!monitor?.enabled || monitor.running || portfolioMonitorBusy) return;
  portfolioMonitorBusy = true;
  monitor.running = true;
  monitor.lastStartedAt = new Date().toISOString();
  monitor.lastError = null;
  monitor.lastRequestId = null;
  try {
    await persistState();
    const session = tjspEprocSession;
    if (!session) throw new Error('TJSP/eproc não está habilitado nesta instância da API.');
    const sessionStatus = await session.status();
    if (sessionStatus.state !== 'authenticated') throw new Error('A sessão TJSP/eproc precisa estar autenticada; faça login manualmente e o monitor tentará novamente no próximo ciclo.');
    const idempotencyKey = `monitor-${randomUUID()}`;
    const payload = {
      schemaVersion: '1.0', idempotencyKey, requestedAt: new Date().toISOString(),
      actor: { type: 'human', id: 'local-monitor' },
      target: { tribunal: 'TJSP', system: 'EPROC', environment: 'LIVE_READ_ONLY' },
      operation: 'process.lookup', input: { processNumber: state.processNumber }, options: { mode: 'read_only' },
    };
    const acceptedAt = new Date().toISOString();
    const requestId = `boxreq_${randomUUID()}`;
    const receipt = { apiVersion: '1.0', requestId, status: 'queued', acceptedAt, message: 'Consulta automática somente de leitura enfileirada localmente.', target: payload.target, operation: payload.operation, links: { self: `/api/v1/box/requests/${requestId}` } };
    const record = { payloadFingerprint: hash(JSON.stringify(payload)), receipt, current: { ...receipt, status: 'queued', updatedAt: acceptedAt, attempts: 0, totalAttempts: 0, maxAttempts: automaticAttemptLimit }, payload };
    requests.set(requestId, record);
    idempotencyKeys.set(hash(idempotencyKey), requestId);
    addEvent('monitor.requested', record, { processNumber: state.processNumber });
    state.monitor.lastRequestId = requestId;
    await persistState();
    executionQueue.push(record);
    queueMicrotask(() => { void processQueue(); });
    const completed = await waitForRequest(record);
    if (completed.status !== 'succeeded' || completed.result?.readOnly !== true) throw new Error(completed.message || `Consulta terminou com status ${completed.status}.`);
    const transfer = await transferResultToLegalOS(record);
    const failed = transfer.documents.filter((item) => item.status === 'failed').length;
    monitor.lastStatus = failed ? 'partial' : 'succeeded';
    monitor.lastSyncedAt = new Date().toISOString();
    monitor.lastError = failed ? `${failed} documento(s) não foram enviados; serão tentados novamente no próximo ciclo.` : null;
    monitor.lastImportedEvents = (transfer.insertedEvents ?? 0) + (transfer.updatedEvents ?? 0);
    monitor.lastTransferredDocuments = transfer.transferredDocuments ?? 0;
    addEvent('monitor.completed', record, { insertedEvents: transfer.insertedEvents ?? 0, updatedEvents: transfer.updatedEvents ?? 0, transferredDocuments: transfer.transferredDocuments ?? 0, failedDocuments: failed });
  } catch (error) {
    monitor.lastStatus = 'failed';
    monitor.lastError = String(error.message ?? error).slice(0, 500);
    const failedRecord = monitor.lastRequestId ? requests.get(monitor.lastRequestId) : null;
    if (failedRecord) addEvent('monitor.failed', failedRecord, { message: monitor.lastError });
  } finally {
    monitor.running = false;
    monitor.nextRunAt = new Date(Date.now() + monitor.intervalMinutes * 60_000).toISOString();
    portfolioMonitorBusy = false;
    await persistState();
  }
}

setInterval(() => {
  if ([...portfolioJobs.values()].some((job) => job.status === 'running')) return;
  const now = Date.now();
  for (const state of syncStates.values()) {
    if (state.monitor?.enabled && !state.monitor.running && Date.parse(state.monitor.nextRunAt ?? 0) <= now) void runMonitor(state);
  }
}, 15_000).unref();

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error('Corpo maior que 32 KB.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('O corpo não contém JSON válido.'), { statusCode: 400 });
  }
}

async function updateLegalOSBoxJob(jobId, update) {
  const legalosUrl = process.env.LEGALOS_API_URL?.trim();
  const legalosKey = process.env.LEGALOS_API_KEY?.trim();
  if (!legalosUrl || !legalosKey) throw new Error('Runtime sem conexão autenticada com o LegalOS.');
  const response = await fetch(new URL(`/api/box-lab/jobs/${encodeURIComponent(jobId)}`, legalosUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${legalosKey}`, 'content-type': 'application/json' },
    body: JSON.stringify(update),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`LegalOS respondeu HTTP ${response.status} ao atualizar o job.`);
}

async function runLegalOSBoxJob(job) {
  const localUrl = `http://127.0.0.1:${port}/api/v1/box/requests`;
  const workerRunId = randomUUID();
  return runLegalOSBoxJobFlow(job, {
    submitLookup: async (currentJob, round) => {
      const payload = {
        schemaVersion: '1.0',
        idempotencyKey: `legalos-${currentJob.id}-${workerRunId}-batch-${round}`,
        requestedAt: new Date().toISOString(),
        target: { tribunal: 'TJSP', system: 'EPROC', environment: 'LIVE_READ_ONLY' },
        operation: 'process.lookup',
        input: { processNumber: currentJob.processNumber },
        options: { mode: 'read_only' },
      };
      const created = await fetch(localUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': payload.idempotencyKey,
          'x-legalos-box-job-id': currentJob.id,
          'x-legalos-case-id': currentJob.caseId,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      const receipt = await created.json().catch(() => ({}));
      if (!created.ok || !receipt.requestId) throw new Error(receipt.message ?? `A API local rejeitou o job (${created.status}).`);
      return receipt;
    },
    waitForRequest: async (requestId, deadline) => {
      while (Date.now() < deadline) {
        const record = requests.get(requestId);
        if (!record) return null;
        if (!['queued', 'running'].includes(record.current.status)) return record;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      return undefined;
    },
    updateJob: updateLegalOSBoxJob,
  });
}

async function pollLegalOSBoxJobs() {
  if (!legalOSJobWorkerEnabled || legalOSJobWorkerBusy || !serverReady || !tjspEprocSession || !autoSyncLegalOS || Date.now() < legalOSJobPollNotBefore) return;
  const legalosUrl = process.env.LEGALOS_API_URL?.trim();
  const legalosKey = process.env.LEGALOS_API_KEY?.trim();
  if (!legalosUrl || !legalosKey) return;
  legalOSJobWorkerBusy = true;
  try {
    const response = await fetch(new URL('/api/box-lab/jobs/claim', legalosUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${legalosKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`LegalOS respondeu HTTP ${response.status} ao buscar trabalho.`);
    const { job } = await response.json();
    if (legalOSJobLastErrorKey) console.info('Worker de jobs do LegalOS restabelecido.');
    legalOSJobPollFailureCount = 0;
    legalOSJobPollNotBefore = 0;
    legalOSJobLastErrorKey = null;
    if (!job) return;
    await updateLegalOSBoxJob(job.id, { status: 'RUNNING', message: 'Worker TJSP/eproc recebeu o job.', progress: { stage: 'claimed' } });
    try {
      await runLegalOSBoxJob(job);
    } catch (error) {
      await updateLegalOSBoxJob(job.id, {
        status: 'FAILED',
        message: String(error?.message ?? error).slice(0, 500),
        errorCode: 'BOX_EXECUTION_FAILED',
        progress: { stage: 'failed' },
      }).catch(() => {});
    }
  } catch (error) {
    legalOSJobPollFailureCount += 1;
    const retryDelay = Math.min(60_000, 4_000 * (2 ** Math.min(legalOSJobPollFailureCount, 4)));
    legalOSJobPollNotBefore = Date.now() + retryDelay;
    const type = error?.name ?? 'erro de rede';
    const message = String(error?.message ?? '').replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
      .replace(/\b(token|password|senha|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
      .replace(/(https?:\/\/[^?\s]+)\?[^\s]+/gi, '$1?[REDACTED]')
      .replace(/\s+/g, ' ').slice(0, 180);
    const errorKey = `${type}:${message}`;
    if (errorKey !== legalOSJobLastErrorKey) {
      console.warn(`Worker de jobs do LegalOS indisponível (${type})${message ? `: ${message}` : ''}. Próxima tentativa em ${Math.ceil(retryDelay / 1000)} s.`);
    }
    legalOSJobLastErrorKey = errorKey;
  } finally {
    legalOSJobWorkerBusy = false;
  }
}

const server = createServer(async (request, response) => {
  const origin = request.headers.origin;
  const url = new URL(request.url ?? '/', `http://${host}:${port}`);

  if (request.method === 'OPTIONS') {
    if (origin && allowedOrigins.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
      response.setHeader('Access-Control-Max-Age', '600');
      response.setHeader('Vary', 'Origin');
    }
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === 'GET' && url.pathname === '/health') {
    const jobWorkerBlockers = [];
    if (!serverReady) jobWorkerBlockers.push('API local pronta');
    if (!legalOSJobWorkerEnabled) jobWorkerBlockers.push('BOX_LAB_JOB_WORKER=1');
    if (!autoSyncLegalOS) jobWorkerBlockers.push('BOX_LAB_AUTO_SYNC_LEGALOS=1');
    if (!tjspEprocSession) jobWorkerBlockers.push('BOX_LAB_ADAPTER=tjsp-eproc');
    if (!legalOSHeartbeatHealth.configured) jobWorkerBlockers.push('LEGALOS_API_URL e LEGALOS_API_KEY');
    if (legalOSHeartbeatHealth.lastHttpStatus !== 200 || !legalOSHeartbeatHealth.lastSuccessAt) jobWorkerBlockers.push('heartbeat LegalOS HTTP 200');
    if (legalOSHeartbeatHealth.sessionState !== 'authenticated') jobWorkerBlockers.push('sessão TJSP/eproc autenticada');
    sendJson(response, 200, {
      status: 'ok',
      service: 'box-lab-api',
      apiVersion: '1.0',
      adapterModes: adapterRegistry.modes,
      storage: 'encrypted-local-file',
      legalOSHeartbeat: legalOSHeartbeatHealth,
      legalOSJobWorker: {
        enabled: legalOSJobWorkerEnabled,
        ready: jobWorkerBlockers.length === 0,
        blockers: jobWorkerBlockers,
      },
    }, origin);
    return;
  }

  const eprocSessionRoute = url.pathname.match(/^\/api\/v1\/(tjsp|tjmg|trf2)-eproc\/session(?:\/(open|close))?$/);
  if (eprocSessionRoute) {
    const tribunal = eprocSessionRoute[1].toUpperCase();
    const session = { TJSP: tjspEprocSession, TJMG: tjmgEprocSession, TRF2: trf2EprocSession }[tribunal];
    const action = eprocSessionRoute[2] ?? 'status';
    if (!session) {
      const adapterName = `${tribunal.toLowerCase()}-eproc`;
      const message = `Reinicie a API com BOX_LAB_ADAPTER=${adapterName} (ou ambos os adaptadores) para habilitar a sessão local.`;
      if (action === 'status') sendJson(response, 200, { enabled: false, state: 'disabled', message }, origin);
      else sendJson(response, 409, errorBody('EPROC_ADAPTER_DISABLED', message), origin);
      return;
    }
    if (action === 'status' && request.method === 'GET') {
      sendJson(response, 200, { enabled: true, ...(await session.status()) }, origin);
      return;
    }
    if (action === 'open' && request.method === 'POST') {
      try {
        sendJson(response, 200, { enabled: true, ...(await session.open()) }, origin);
      } catch (error) {
        sendJson(response, 503, errorBody('EPROC_BROWSER_UNAVAILABLE', `Não foi possível abrir o navegador local do eproc: ${error.message}`), origin);
      }
      return;
    }
    if (action === 'close' && request.method === 'POST') {
      await session.close();
      sendJson(response, 200, { enabled: true, state: 'closed', message: `A janela local do ${tribunal}/eproc foi fechada.` }, origin);
      return;
    }
  }

  const pdpjSessionRoute = url.pathname.match(/^\/api\/v1\/(trf2|trf3)-pdpj\/session(?:\/(open|close))?$/);
  if (pdpjSessionRoute) {
    const tribunalSlug = pdpjSessionRoute[1];
    const action = pdpjSessionRoute[2] ?? 'status';
    const tribunal = tribunalSlug.toUpperCase();
    const session = tribunalSlug === 'trf3' ? trf3PdpjSession : trf2PdpjSession;
    if (!session) {
      const message = `Reinicie a API com BOX_LAB_ADAPTER=${tribunalSlug}-pdpj para habilitar a sessão ${tribunal}/PDPJ.`;
      if (action === 'status') sendJson(response, 200, { enabled: false, state: 'disabled', message }, origin);
      else sendJson(response, 409, errorBody('PDPJ_ADAPTER_DISABLED', message), origin);
      return;
    }
    if (action === 'status' && request.method === 'GET') {
      sendJson(response, 200, { enabled: true, ...(await session.status()) }, origin);
      return;
    }
    if (action === 'open' && request.method === 'POST') {
      try { sendJson(response, 200, { enabled: true, ...(await session.open()) }, origin); }
      catch (error) { sendJson(response, 503, errorBody('PDPJ_BROWSER_UNAVAILABLE', `Não foi possível abrir o Portal Jus.br: ${error.message}`), origin); }
      return;
    }
    if (action === 'close' && request.method === 'POST') {
      await session.close();
      sendJson(response, 200, { enabled: true, state: 'closed', message: 'A janela local do Portal Jus.br foi fechada.' }, origin);
      return;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/v1/box/requests') {
    const requestedLimit = Number(url.searchParams.get('limit') ?? 25);
    const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;
    const items = [...requests.values()].map((record) => record.current).reverse().slice(0, limit);
    sendJson(response, 200, { items, count: items.length }, origin);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/v1/box/events') {
    const requestedLimit = Number(url.searchParams.get('limit') ?? 25);
    const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 100) : 25;
    const items = events.slice(0, limit);
    sendJson(response, 200, { items, count: items.length }, origin);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/v1/box/queue') {
    const counts = { queued: 0, running: 0, waiting_adapter: 0, simulated: 0, succeeded: 0, awaiting_human: 0, failed: 0, interrupted: 0 };
    for (const record of requests.values()) {
      if (Object.hasOwn(counts, record.current.status)) counts[record.current.status] += 1;
    }
    const retryWaiting = [...requests.values()].filter((record) => record.current.status === 'queued' && Date.parse(record.current.nextAttemptAt ?? 0) > Date.now()).length;
    const nextRetryAt = [...requests.values()].map((record) => record.current.nextAttemptAt).filter((value) => value && Date.parse(value) > Date.now()).sort()[0] ?? null;
    sendJson(response, 200, { mode: 'encrypted-local-file', durability: 'atomic-encrypted-snapshot', counts, retryWaiting, nextRetryAt, total: Object.values(counts).reduce((sum, count) => sum + count, 0) }, origin);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/v1/box/monitors') {
    const items = [...syncStates.entries()].filter(([, state]) => state.monitor).map(([processKey, state]) => ({ processKey, processNumber: state.processNumber, ...state.monitor }));
    sendJson(response, 200, { items }, origin);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/v1/box/monitors') {
    try {
      const payload = await readJson(request);
      const source = requests.get(payload?.requestId);
      if (!source || source.current.status !== 'succeeded' || source.current.result?.readOnly !== true || source.current.result?.source !== 'TJSP eproc') {
        sendJson(response, 409, errorBody('MONITOR_BASELINE_REQUIRED', 'O monitor MVP aceita uma consulta concluída e somente leitura do TJSP/eproc.'), origin);
        return;
      }
      if (payload.baselineConfirmed !== true) {
        sendJson(response, 422, errorBody('BASELINE_CONFIRMATION_REQUIRED', 'Confirme que o resultado inicial já foi enviado ao LegalOS antes de ativar o monitor.'), origin);
        return;
      }
      const intervalMinutes = Number(payload.intervalMinutes ?? 60);
      if (![15, 30, 60, 180, 360, 720, 1440].includes(intervalMinutes)) {
        sendJson(response, 422, errorBody('INVALID_MONITOR_INTERVAL', 'Intervalo permitido: 15, 30, 60, 180, 360, 720 ou 1440 minutos.'), origin);
        return;
      }
      const key = tjspProcessKey(source.current.result);
      let state = syncStates.get(key);
      if (!state) {
        const highest = Math.max(0, ...(source.current.result.events ?? []).map((event) => Number(event.number) || 0));
        state = { processNumber: source.current.result.processNumber, initializedAt: new Date().toISOString(), lastSeenEventNumber: highest, baselineEventNumber: highest, events: {}, documents: {} };
        syncStates.set(key, state);
      }
      if (!state.legalosDocuments) state.legalosDocuments = {};
      const baseline = normalizeProcessSync(source.current);
      for (const doc of baseline.documents) {
        if (doc.retrievalStatus !== 'downloaded') continue;
        const bytes = await store.readDocument(doc.externalId);
        if (bytes) state.legalosDocuments[doc.externalId] = { sha256: hash(bytes), status: 'stored', documentId: null, transferredAt: new Date().toISOString(), baseline: true };
      }
      const now = new Date();
      state.monitor = { enabled: true, running: false, intervalMinutes, createdAt: state.monitor?.createdAt ?? now.toISOString(), lastStatus: 'baseline_confirmed', lastSyncedAt: now.toISOString(), lastRequestId: source.receipt.requestId, nextRunAt: new Date(now.getTime() + intervalMinutes * 60_000).toISOString(), lastError: null };
      await persistState();
      sendJson(response, 201, { processNumber: state.processNumber, ...state.monitor }, origin);
    } catch (error) {
      sendJson(response, error.statusCode ?? 400, errorBody(error.code ?? 'MONITOR_SETUP_FAILED', error.message), origin);
    }
    return;
  }

  const monitorAction = url.pathname.match(/^\/api\/v1\/box\/monitors\/([0-9]{20})\/(pause|resume|delete|run)$/);
  if (monitorAction && request.method === 'POST') {
    const [, processKey, action] = monitorAction;
    const state = syncStates.get(processKey);
    if (!state?.monitor) { sendJson(response, 404, errorBody('MONITOR_NOT_FOUND', 'Monitor não encontrado.'), origin); return; }
    if (action === 'delete') delete state.monitor;
    else if (action === 'run') {
      if (!state.monitor.enabled) { sendJson(response, 409, errorBody('MONITOR_PAUSED', 'Retome o monitor antes de executar uma consulta.'), origin); return; }
      if (state.monitor.running) { sendJson(response, 409, errorBody('MONITOR_RUNNING', 'Já existe um ciclo em andamento para este processo.'), origin); return; }
      state.monitor.nextRunAt = new Date().toISOString();
    } else { state.monitor.enabled = action === 'resume'; state.monitor.nextRunAt = new Date(Date.now() + state.monitor.intervalMinutes * 60_000).toISOString(); }
    await persistState();
    sendJson(response, 200, { processNumber: state.processNumber, ...(state.monitor ?? { enabled: false, removed: true }) }, origin);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/v1/box/portfolio/discover') {
    if (!tjspEprocSession) { sendJson(response, 409, errorBody('EPROC_ADAPTER_DISABLED', 'Reinicie a API com TJSP/eproc habilitado para descobrir a carteira.'), origin); return; }
    try {
      const discovery = await tjspEprocSession.discoverProcessNumbers();
      if (discovery.status !== 'succeeded') { sendJson(response, 409, errorBody(discovery.status === 'awaiting_human' ? 'EPROC_LOGIN_REQUIRED' : 'EPROC_PROCESS_LIST_UNAVAILABLE', discovery.message), origin); return; }
      if (!discovery.processNumbers.length) { sendJson(response, 422, errorBody('EPROC_PROCESS_LIST_EMPTY', 'Não encontrei números CNJ na página Relação de Processos.'), origin); return; }
      // Do not register cases from a partial eproc listing: only a fully-read portfolio is authoritative.
      const matches = await matchLegalOSCases(discovery.processNumbers, { createMissing: discovery.completeListRead });
      const jobId = `boxportfolio_${randomUUID()}`;
      const job = {
        jobId, status: 'discovered', createdAt: new Date().toISOString(),
        processNumbers: discovery.processNumbers, matches: matches.matched, createdCases: matches.created,
        unmatched: matches.unmatched, ambiguous: matches.ambiguous, unavailable: matches.unavailable,
        creationFailed: matches.creationFailed, completeListRead: discovery.completeListRead, pagesRead: discovery.pagesRead,
        warning: discovery.message, total: matches.matched.length, completed: 0, succeeded: 0, failed: 0, results: [],
      };
      portfolioJobs.set(jobId, job);
      await persistState();
      sendJson(response, 200, job, origin);
    } catch (error) {
      sendJson(response, 502, errorBody('PORTFOLIO_DISCOVERY_FAILED', error.message), origin);
    }
    return;
  }

  const portfolioJobRoute = url.pathname.match(/^\/api\/v1\/box\/portfolio\/jobs\/(boxportfolio_[a-f0-9-]+)(?:\/(start))?$/i);
  if (portfolioJobRoute && request.method === 'GET' && !portfolioJobRoute[2]) {
    const job = portfolioJobs.get(portfolioJobRoute[1]);
    if (!job) { sendJson(response, 404, errorBody('PORTFOLIO_JOB_NOT_FOUND', 'Descoberta não encontrada.'), origin); return; }
    sendJson(response, 200, job, origin);
    return;
  }

  if (portfolioJobRoute && request.method === 'POST' && portfolioJobRoute[2] === 'start') {
    const job = portfolioJobs.get(portfolioJobRoute[1]);
    if (!job || job.status !== 'discovered') { sendJson(response, 409, errorBody('PORTFOLIO_JOB_NOT_READY', 'A descoberta não está disponível para iniciar.'), origin); return; }
    if (!job.completeListRead) { sendJson(response, 409, errorBody('PORTFOLIO_LIST_INCOMPLETE', job.warning || 'O eproc não confirmou que todas as páginas foram lidas. Atualize a descoberta antes de sincronizar.'), origin); return; }
    if (!tjspEprocSession || (await tjspEprocSession.status()).state !== 'authenticated') { sendJson(response, 409, errorBody('EPROC_LOGIN_REQUIRED', 'A sessão local do TJSP/eproc precisa permanecer autenticada.'), origin); return; }
    if (!job.matches.length) { sendJson(response, 409, errorBody('PORTFOLIO_NO_MATCHES', 'Nenhum processo da carteira correspondeu a um cadastro visível no LegalOS.'), origin); return; }
    try {
      const options = await readJson(request);
      const intervalMinutes = Number(options.intervalMinutes ?? 60);
      const enableMonitoring = options.enableMonitoring !== false;
      if (enableMonitoring && ![15, 30, 60, 180, 360, 720, 1440].includes(intervalMinutes)) {
        sendJson(response, 422, errorBody('INVALID_MONITOR_INTERVAL', 'Intervalo permitido: 15, 30, 60, 180, 360, 720 ou 1440 minutos.'), origin);
        return;
      }
      const queuedRecords = [];
      job.status = 'running';
      job.monitorIntervalMinutes = enableMonitoring ? intervalMinutes : null;
      job.startedAt = new Date().toISOString();
      job.total = job.matches.length;
      job.completed = 0; job.succeeded = 0; job.failed = 0; job.results = [];
      job.processStates = Object.fromEntries(job.matches.map((match) => [match.processNumber, { status: 'queued', attempts: 0 }]));
      for (const match of job.matches) queuedRecords.push(enqueuePortfolioCase(job, match));
      try { await persistState(); }
      catch (error) {
        for (const record of queuedRecords) { requests.delete(record.receipt.requestId); idempotencyKeys.delete(hash(record.payload.idempotencyKey)); }
        for (let index = events.length - 1; index >= 0; index -= 1) if (events[index].target?.tribunal === 'TJSP' && events[index].portfolioJobId === job.jobId) events.splice(index, 1);
        job.status = 'discovered'; job.startedAt = null;
        throw error;
      }
      executionQueue.push(...queuedRecords);
      sendJson(response, 202, { jobId: job.jobId, status: job.status, total: job.total, monitorIntervalMinutes: job.monitorIntervalMinutes }, origin);
      queueMicrotask(() => { void processQueue(); });
    } catch (error) {
      sendJson(response, error.statusCode ?? 400, errorBody(error.code ?? 'PORTFOLIO_SYNC_START_FAILED', error.message), origin);
    }
    return;
  }

  const documentMatch = url.pathname.match(/^\/api\/v1\/box\/documents\/([a-f0-9]{64})$/i);
  if (request.method === 'GET' && documentMatch) {
    const documentKey = documentMatch[1].toLowerCase();
    let metadata = null;
    for (const state of syncStates.values()) {
      if (state.documents?.[documentKey]?.status === 'saved') {
        metadata = state.documents[documentKey];
        break;
      }
    }
    if (!metadata) {
      sendJson(response, 404, errorBody('DOCUMENT_NOT_FOUND', 'Documento não encontrado no armazenamento local.'), origin);
      return;
    }
    try {
      const bytes = await store.readDocument(documentKey);
      if (!bytes) {
        sendJson(response, 404, errorBody('DOCUMENT_FILE_MISSING', 'O registro existe, mas o arquivo criptografado não foi encontrado.'), origin);
        return;
      }
      const safeName = String(metadata.fileName ?? 'documento').replace(/[\r\n"\\]/g, '_');
      if (origin && allowedOrigins.has(origin)) {
        response.setHeader('Access-Control-Allow-Origin', origin);
        response.setHeader('Vary', 'Origin');
      }
      const inline = url.searchParams.get('view') === '1';
      const contentType = String(metadata.contentType ?? 'application/octet-stream').toLowerCase().split(';')[0].trim();
      if (inline && !['application/pdf', 'text/html'].includes(contentType)) {
        sendJson(response, 415, errorBody('DOCUMENT_PREVIEW_UNSUPPORTED', 'A visualização interna aceita apenas PDF e HTML.'), origin);
        return;
      }
      const frameAncestors = [...allowedOrigins].join(' ');
      response.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': bytes.length,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(inline ? {
          'Content-Security-Policy': contentType === 'text/html'
            ? `default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox; frame-ancestors ${frameAncestors}`
            : `frame-ancestors ${frameAncestors}`,
          'Referrer-Policy': 'no-referrer',
        } : {}),
      });
      response.end(bytes);
    } catch (error) {
      sendJson(response, 500, errorBody('DOCUMENT_READ_FAILED', error.message), origin);
    }
    return;
  }

  const forwardMatch = url.pathname.match(/^\/api\/v1\/box\/requests\/(boxreq_[a-f0-9-]+)\/sync-to-legalos$/i);
  if (request.method === 'POST' && forwardMatch) {
    const record = requests.get(forwardMatch[1]);
    if (!record) {
      sendJson(response, 404, errorBody('REQUEST_NOT_FOUND', 'Pedido não encontrado nesta instância local.'), origin);
      return;
    }
    if (autoSyncLegalOS && ['running', 'succeeded'].includes(record.current.legalosTransfer?.status)) {
      sendJson(response, 409, errorBody('AUTOMATIC_TRANSFER_ALREADY_DONE', 'A transferência automática já está em andamento ou foi concluída.'), origin);
      return;
    }
    try {
      const transferred = await transferResultToLegalOS(record);
      const failedDocuments = (transferred.documents ?? []).filter((item) => item.status === 'failed').length;
      record.current.legalosTransfer = {
        status: failedDocuments ? 'partial' : 'succeeded',
        completedAt: new Date().toISOString(),
        insertedEvents: transferred.insertedEvents ?? 0,
        updatedEvents: transferred.updatedEvents ?? 0,
        transferredDocuments: transferred.transferredDocuments ?? 0,
        failedDocuments,
      };
      await persistState();
      sendJson(response, 200, transferred, origin);
    } catch (error) {
      if (autoSyncLegalOS) {
        record.current.legalosTransfer = { status: 'failed', completedAt: new Date().toISOString(), message: String(error.message ?? error).slice(0, 500) };
        await persistState().catch(() => {});
      }
      sendJson(response, error.statusCode ?? 502, errorBody(error.code ?? 'LEGALOS_CONNECTION_FAILED', `Falha ao enviar resultado ao LegalOS: ${error.message}`), origin);
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/v1/box/requests') {
    if (!request.headers['content-type']?.includes('application/json')) {
      sendJson(response, 415, errorBody('UNSUPPORTED_MEDIA_TYPE', 'Use Content-Type: application/json.'), origin);
      return;
    }
    try {
      const payload = await readJson(request);
      const errors = validateRequest(payload);
      if (errors.length) {
        sendJson(response, 422, errorBody('VALIDATION_ERROR', 'O pedido não passou pela validação.', errors), origin);
        return;
      }

      const headerKey = request.headers['idempotency-key'];
      if (headerKey && headerKey !== payload.idempotencyKey) {
        sendJson(response, 422, errorBody('VALIDATION_ERROR', 'O header Idempotency-Key deve ser igual ao campo idempotencyKey.'), origin);
        return;
      }
      const idempotencyKeyHash = hash(payload.idempotencyKey);
      const payloadFingerprint = hash(JSON.stringify({
        schemaVersion: payload.schemaVersion,
        target: payload.target,
        operation: payload.operation,
        input: payload.input,
        options: payload.options ?? {},
      }));
      const previousId = idempotencyKeys.get(idempotencyKeyHash);
      if (previousId) {
        const previous = requests.get(previousId);
        if (!previous || previous.payloadFingerprint !== payloadFingerprint) {
          sendJson(response, 409, errorBody('IDEMPOTENCY_CONFLICT', 'Esta chave já foi usada com outro conteúdo.'), origin);
          return;
        }
        sendJson(response, 202, previous.receipt, origin);
        return;
      }

      const acceptedAt = new Date().toISOString();
      const legalOSJobId = request.headers['x-legalos-box-job-id'];
      const legalOSCaseId = request.headers['x-legalos-case-id'];
      const linkedToLegalOS = typeof legalOSJobId === 'string' || typeof legalOSCaseId === 'string';
      if (linkedToLegalOS && (!legalOSJobWorkerEnabled || typeof legalOSJobId !== 'string' || !/^[0-9a-f-]{36}$/i.test(legalOSJobId) || typeof legalOSCaseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(legalOSCaseId))) {
        sendJson(response, 403, errorBody('LEGALOS_JOB_LINK_FORBIDDEN', 'Vínculo de job LegalOS inválido ou não habilitado neste runtime.'), origin);
        return;
      }
      const requestId = `boxreq_${randomUUID()}`;
      const receipt = {
        apiVersion: '1.0',
        requestId,
        status: 'queued',
        acceptedAt,
        message: 'Pedido validado e enfileirado localmente. A execução no tribunal ainda não foi iniciada.',
        target: payload.target,
        operation: payload.operation,
        links: { self: `/api/v1/box/requests/${requestId}` },
      };
      const record = {
        payloadFingerprint,
        receipt,
        current: { ...receipt, status: 'queued', updatedAt: acceptedAt, attempts: 0, totalAttempts: 0, maxAttempts: automaticAttemptLimit },
        payload,
      };
      if (linkedToLegalOS) {
        record.current.legalOSJobId = legalOSJobId;
        record.current.legalOSCaseId = legalOSCaseId;
      }
      requests.set(requestId, record);
      idempotencyKeys.set(idempotencyKeyHash, requestId);
      addEvent('request.accepted', record);
      addEvent('request.queued', record);
      try {
        await persistState();
      } catch (error) {
        requests.delete(requestId);
        idempotencyKeys.delete(idempotencyKeyHash);
        for (let index = events.length - 1; index >= 0; index -= 1) {
          if (events[index].requestId === requestId) events.splice(index, 1);
        }
        error.statusCode = 503;
        error.code = 'STORE_UNAVAILABLE';
        throw error;
      }
      executionQueue.push(record);
      sendJson(response, 202, record.receipt, origin);
      queueMicrotask(() => { void processQueue(); });
    } catch (error) {
      const status = error.statusCode ?? 400;
      const code = error.code ?? (status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 503 ? 'STORE_UNAVAILABLE' : 'INVALID_JSON');
      sendJson(response, status, errorBody(code, error.message), origin);
    }
    return;
  }

  const match = url.pathname.match(/^\/api\/v1\/box\/requests\/(boxreq_[a-f0-9-]+)$/i);
  const retryMatch = url.pathname.match(/^\/api\/v1\/box\/requests\/(boxreq_[a-f0-9-]+)\/retry$/i);
  if (request.method === 'POST' && retryMatch) {
    const record = requests.get(retryMatch[1]);
    if (!record) { sendJson(response, 404, errorBody('REQUEST_NOT_FOUND', 'Pedido não encontrado nesta instância local.'), origin); return; }
    try { sendJson(response, 202, await manuallyRetryRequest(record), origin); }
    catch (error) { sendJson(response, error.statusCode ?? 409, errorBody(error.code ?? 'REQUEST_RETRY_FAILED', error.message), origin); }
    return;
  }
  if (request.method === 'GET' && match) {
    const record = requests.get(match[1]);
    if (!record) {
      sendJson(response, 404, errorBody('REQUEST_NOT_FOUND', 'Pedido não encontrado nesta instância local.'), origin);
      return;
    }
    sendJson(response, 200, record.current, origin);
    return;
  }

  sendJson(response, 404, errorBody('NOT_FOUND', 'Rota não encontrada.'), origin);
});

server.listen(port, host, () => {
  console.log(`Box Lab API ouvindo em http://${host}:${port} (somente recebimento local)`);
  activatePersistedQueue();
});

server.on('close', () => { void tjspEprocSession?.close(); void tjmgEprocSession?.close(); void trf2EprocSession?.close(); });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await Promise.all([tjspEprocSession?.close(), tjmgEprocSession?.close(), trf2EprocSession?.close()]);
    server.close(() => process.exit(0));
  });
}
