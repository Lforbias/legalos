import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeProcessSync } from './normalize-process-sync.mjs';

const request = {
  requestId: 'boxreq_fixture_eproc_1',
  status: 'succeeded',
  acceptedAt: '2026-11-24T19:30:00.000Z',
  updatedAt: '2026-11-24T19:32:00.000Z',
  target: { tribunal: 'TJSP', system: 'EPROC', environment: 'LIVE_READ_ONLY' },
  result: {
    source: 'TJSP eproc',
    processNumber: '0000001-23.2026.8.26.0001',
    class: 'Procedimento demonstrativo',
    competence: 'Cível',
    filedAt: '21/10/2025 18:06:34',
    caseStatus: 'MOVIMENTO',
    courtUnit: 'Vara demonstrativa',
    completeEventHistory: true,
    documentCount: 3,
    retrievedAt: '2026-11-24T19:32:00.000Z',
    readOnly: true,
    events: [
      { number: '1', date: '10/11/2026 13:30:59', description: 'Evento demonstrativo 1', documents: [
        { documentKey: 'a'.repeat(64), label: 'DESPADEC1', type: 'pdf', fileName: '1_DESPADEC1.pdf', status: 'saved', sizeBytes: 1200, sha256: 'b'.repeat(64) },
        { documentKey: 'c'.repeat(64), label: 'ANEXO1', type: 'pdf', fileName: '1_ANEXO1.pdf', status: 'failed' },
      ] },
      { number: '2', date: '11/11/2026 09:00:00', description: 'Evento demonstrativo 2', documents: [
        { documentKey: 'd'.repeat(64), label: 'PET1', type: 'html', fileName: '2_PET1.html', status: 'failed' },
      ] },
    ],
    incremental: {
      completeEventHistory: true,
      lastSeenEventNumber: 2,
      documentsUpdated: [
        { eventNumber: '1', label: 'ANEXO1', fileName: '1_ANEXO1.pdf', status: 'failed', lastError: 'HTML retornado: https://portal.example/download?hash=must-not-leak' },
      ],
    },
  },
};

test('normaliza uma sincronização parcial sem perder eventos, vínculos e estados dos documentos', () => {
  const output = normalizeProcessSync(request);
  assert.equal(output.sync.status, 'partial');
  assert.deepEqual(output.sync.coverage, { events: 'complete', documents: 'partial' });
  assert.deepEqual(output.sync.counts, { events: 2, documents: 3, downloaded: 1, pending: 0, failed: 2 });
  assert.equal(output.events[0].occurredAt, '2026-11-10T16:30:59.000Z');
  assert.equal(output.events[0].documentIds.length, 2);
  assert.equal(output.events[1].documentIds.length, 1);
  assert.equal(output.documents.find((document) => document.label === 'DESPADEC1').mediaType, 'application/pdf');
  assert.equal(output.documents.find((document) => document.label === 'PET1').mediaType, 'text/html');
  assert(!JSON.stringify(output).includes('must-not-leak'));
  assert(!JSON.stringify(output).includes('?hash='));
});

test('recusa resultados sem garantia explícita de somente leitura', () => {
  assert.throws(() => normalizeProcessSync({ ...request, result: { ...request.result, readOnly: false } }), /somente leitura/);
});
