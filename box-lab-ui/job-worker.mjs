const DEFAULT_MAX_BACKFILL_ROUNDS = 12;
const DEFAULT_MAX_ROUNDS_WITHOUT_PROGRESS = 3;
const DEFAULT_JOB_TIMEOUT_MS = 30 * 60_000;

/** Runs one LegalOS job through bounded incremental document backfill rounds. */
export async function runLegalOSBoxJob(job, {
  submitLookup,
  waitForRequest,
  updateJob,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  now = () => Date.now(),
  maxBackfillRounds = DEFAULT_MAX_BACKFILL_ROUNDS,
  maxRoundsWithoutProgress = DEFAULT_MAX_ROUNDS_WITHOUT_PROGRESS,
  timeoutMs = DEFAULT_JOB_TIMEOUT_MS,
} = {}) {
  if (!job?.id || !job?.caseId || !job?.processNumber) throw new TypeError('O job LegalOS precisa informar id, caseId e processNumber.');
  if (typeof submitLookup !== 'function' || typeof waitForRequest !== 'function' || typeof updateJob !== 'function') {
    throw new TypeError('O worker LegalOS precisa de submitLookup, waitForRequest e updateJob.');
  }

  const deadline = now() + timeoutMs;
  const savedDocumentKeys = new Set();
  let roundsWithoutProgress = 0;
  let lastRecord = null;

  for (let round = 0; round < maxBackfillRounds && now() < deadline; round += 1) {
    const receipt = await submitLookup(job, round + 1);
    if (!receipt?.requestId) throw new Error('A API local não devolveu o identificador do pedido.');
    const record = await waitForRequest(receipt.requestId, deadline);
    if (record === null) throw new Error('O pedido local desapareceu da fila persistente.');
    if (!record) throw new Error('A consulta excedeu o tempo máximo de 30 minutos.');
    if (['queued', 'running'].includes(record.current?.status)) throw new Error('A consulta excedeu o tempo máximo de 30 minutos.');
    lastRecord = record;

    const result = record.current.result;
    const incremental = result?.incremental ?? {};
    const documents = (result?.events ?? []).flatMap((event) => event.documents ?? []);
    const pendingDocuments = documents.filter((document) => ['pending', 'failed'].includes(document.status)).length;
    const incompleteHistory = result?.completeEventHistory === false || incremental.historicalBackfillComplete === false;
    const transfer = record.current.legalosTransfer;
    const transferNeedsRetry = transfer?.status === 'failed' || transfer?.status === 'partial' || Number(transfer?.failedDocuments ?? 0) > 0;
    const needsBackfill = record.current.status === 'succeeded'
      && (pendingDocuments > 0 || incompleteHistory || transferNeedsRetry);
    if (!needsBackfill) break;

    let madeProgress = false;
    for (const document of incremental.documentsSaved ?? []) {
      if (document.documentKey && !savedDocumentKeys.has(document.documentKey)) {
        savedDocumentKeys.add(document.documentKey);
        madeProgress = true;
      }
    }
    if (madeProgress) roundsWithoutProgress = 0;
    else roundsWithoutProgress += 1;

    if (roundsWithoutProgress >= maxRoundsWithoutProgress || round === maxBackfillRounds - 1) break;
    await updateJob(job.id, {
      status: 'RUNNING',
      message: `Retrocarga em andamento: lote ${round + 1}; ${pendingDocuments} documento(s) ainda pendente(s).`,
      progress: {
        stage: 'backfill',
        events: Number(result?.events?.length ?? 0),
        documents: Number(result?.documentCount ?? 0),
        transferredDocuments: Number(transfer?.transferredDocuments ?? 0),
        failedDocuments: Math.max(pendingDocuments, Number(transfer?.failedDocuments ?? 0)),
      },
    });
    await sleep(5_000);
  }

  if (!lastRecord) throw new Error('A consulta excedeu o tempo máximo de 30 minutos.');
  const result = lastRecord.current.result;
  const transfer = lastRecord.current.legalosTransfer;
  const documents = (result?.events ?? []).flatMap((event) => event.documents ?? []);
  const uncapturedDocuments = documents.filter((document) => document.status !== 'saved').length;
  const incompleteHistory = result?.completeEventHistory === false || result?.incremental?.historicalBackfillComplete === false;
  const failedDocuments = Math.max(uncapturedDocuments, Number(transfer?.failedDocuments ?? 0));
  const finalStatus = lastRecord.current.status === 'awaiting_human'
    ? 'NEEDS_USER'
    : lastRecord.current.status !== 'succeeded' || transfer?.status === 'failed'
      ? 'FAILED'
      : failedDocuments || incompleteHistory || transfer?.status === 'partial' ? 'PARTIAL' : 'SUCCEEDED';

  await updateJob(job.id, {
    status: finalStatus,
    message: finalStatus === 'SUCCEEDED'
      ? 'Consulta concluída e dados enviados ao processo no LegalOS.'
      : finalStatus === 'PARTIAL'
        ? `Consulta parcial após a retrocarga automática: ${incompleteHistory ? 'histórico de eventos incompleto' : `${failedDocuments} anexo(s) ainda não capturado(s)`}.`
        : finalStatus === 'NEEDS_USER'
          ? 'O tribunal exige uma ação humana para continuar a sessão.'
          : String(transfer?.message ?? lastRecord.current.message ?? 'A consulta ou a transferência ao LegalOS falhou.').slice(0, 500),
    errorCode: finalStatus === 'FAILED' ? 'BOX_EXECUTION_FAILED' : null,
    progress: {
      stage: finalStatus.toLowerCase(),
      events: Number(result?.events?.length ?? 0),
      documents: Number(result?.documentCount ?? result?.documents?.length ?? 0),
      transferredDocuments: Number(transfer?.transferredDocuments ?? 0),
      failedDocuments,
    },
  });
  return lastRecord;
}
