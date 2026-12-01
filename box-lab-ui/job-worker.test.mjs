import assert from 'node:assert/strict';
import test from 'node:test';
import { runLegalOSBoxJob } from './job-worker.mjs';

const job = { id: 'job-1', caseId: 'case-1', processNumber: '0000001-23.2026.8.26.0001' };
const transfer = (extra = {}) => ({ status: 'succeeded', transferredDocuments: 2, failedDocuments: 0, ...extra });
const record = ({ status = 'succeeded', documents = [], saved = [], completeEventHistory = true, transferState = transfer() } = {}) => ({
  current: {
    status,
    message: 'consulta',
    legalosTransfer: transferState,
    result: {
      readOnly: true,
      completeEventHistory,
      documentCount: documents.length,
      events: [{ number: '1', documents }],
      incremental: { historicalBackfillComplete: true, documentsSaved: saved },
    },
  },
});

function runner(records, updates = []) {
  let requestCount = 0;
  return {
    run: () => runLegalOSBoxJob(job, {
      submitLookup: async (_job, round) => ({ requestId: `request-${round}` }),
      waitForRequest: async () => records[requestCount++],
      updateJob: async (_id, update) => updates.push(update),
      sleep: async () => {},
      now: () => 0,
    }),
    get requestCount() { return requestCount; },
  };
}

test('repeats lookup to capture pending attachments, then completes the same job', async () => {
  const updates = [];
  const flow = runner([
    record({ documents: [{ status: 'saved' }, { status: 'pending' }], saved: [{ documentKey: 'doc-1' }] }),
    record({ documents: [{ status: 'saved' }, { status: 'saved' }] }),
  ], updates);

  await flow.run();

  assert.equal(flow.requestCount, 2);
  assert.equal(updates.at(-1).status, 'SUCCEEDED');
  assert.equal(updates[0].progress.stage, 'backfill');
});

test('stops after three rounds without progress and leaves the job partial', async () => {
  const updates = [];
  const flow = runner(Array.from({ length: 3 }, () => record({ documents: [{ status: 'failed' }] })), updates);

  await flow.run();

  assert.equal(flow.requestCount, 3);
  assert.equal(updates.at(-1).status, 'PARTIAL');
  assert.match(updates.at(-1).message, /1 anexo/);
});

test('does not mark incomplete event history as successful', async () => {
  const updates = [];
  const flow = runner(Array.from({ length: 3 }, () => record({ completeEventHistory: false })), updates);

  await flow.run();

  assert.equal(flow.requestCount, 3);
  assert.equal(updates.at(-1).status, 'PARTIAL');
  assert.match(updates.at(-1).message, /histórico de eventos incompleto/);
});

test('retries LegalOS transfer failures and completes when delivery recovers', async () => {
  const updates = [];
  const flow = runner([
    record({ transferState: transfer({ status: 'failed', message: 'HTTP 503' }) }),
    record(),
  ], updates);

  await flow.run();

  assert.equal(flow.requestCount, 2);
  assert.equal(updates.at(-1).status, 'SUCCEEDED');
});

test('rejects a malformed job before submitting a tribunal request', async () => {
  await assert.rejects(() => runLegalOSBoxJob({}, {
    submitLookup: async () => assert.fail('não deve consultar o tribunal'),
    waitForRequest: async () => null,
    updateJob: async () => {},
    sleep: async () => {},
  }), /id, caseId e processNumber/);
});
