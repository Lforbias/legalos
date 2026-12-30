import { createHash } from 'node:crypto';

function dateTime(value, timeZone = 'America/Sao_Paulo') {
  if (!value) return null;
  if (typeof value !== 'string') return null;
  const iso = new Date(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(iso.getTime())) return iso.toISOString();

  const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return null;
  const [, day, month, year, hour = '0', minute = '0', second = '0'] = match;
  const localAsUtc = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  const zonedAsUtc = (timestamp) => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp)).map(({ type, value: part }) => [type, part]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  };
  const firstOffset = zonedAsUtc(localAsUtc) - localAsUtc;
  let instant = localAsUtc - firstOffset;
  const adjustedOffset = zonedAsUtc(instant) - instant;
  instant = localAsUtc - adjustedOffset;
  const parsed = new Date(instant);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function safeErrorMessage(message) {
  if (!message) return null;
  return String(message)
    .replace(/https?:\/\/[^\s)\]]+/gi, (raw) => {
      try { const url = new URL(raw); return `${url.origin}${url.pathname}`; }
      catch { return '[URL removida]'; }
    })
    .replace(/\b(cookie|token|password|senha|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .slice(0, 2000);
}

function retrievalStatus(status) {
  if (status === 'saved' || status === 'downloaded') return 'downloaded';
  if (status === 'pending') return 'pending';
  if (status === 'failed') return 'failed';
  return 'not_available';
}

function mediaType(document) {
  const declared = document.contentType ?? document.mediaType;
  if (typeof declared === 'string' && declared.includes('/')) return declared.split(';')[0].trim().toLowerCase();
  const type = String(document.type ?? document.expectedType ?? '').toLowerCase();
  if (type === 'pdf') return 'application/pdf';
  if (type === 'html') return 'text/html';
  if (TYPE_MEDIA[type]) return TYPE_MEDIA[type];
  const fileName = String(document.fileName ?? '').toLowerCase();
  if (fileName.endsWith('.pdf')) return 'application/pdf';
  if (fileName.endsWith('.html') || fileName.endsWith('.htm')) return 'text/html';
  return null;
}

const TYPE_MEDIA = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', tif: 'image/tiff', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4',
};

function fallbackDocumentId({ tribunal, system, processNumber, eventNumber, label, fileName }) {
  return createHash('sha256')
    .update([tribunal, system, processNumber.replace(/\D/g, ''), eventNumber ?? '', label ?? '', fileName ?? ''].join('|'))
    .digest('hex');
}

/**
 * Convert a saved Box Lab request detail into the tribunal-neutral v1 manifest.
 * File bytes are intentionally excluded; the caller transfers them separately.
 */
export function normalizeProcessSync(boxRequest, { timeZone = 'America/Sao_Paulo' } = {}) {
  const result = boxRequest?.result;
  if (!result || result.readOnly !== true) throw new TypeError('A normalização exige resultado de consulta explicitamente somente leitura.');
  if (!result.processNumber || !Array.isArray(result.events)) throw new TypeError('A resposta do adaptador não contém processo e lista de eventos.');

  const target = boxRequest.target ?? {};
  const sourceMatch = String(result.source ?? '').match(/^([A-Z0-9]+)\s+(eproc|PDPJ|PJe)$/i);
  const tribunal = String(target.tribunal ?? sourceMatch?.[1] ?? '').toUpperCase();
  const system = String(target.system ?? sourceMatch?.[2] ?? '').toUpperCase();
  if (!tribunal || !system) throw new TypeError('Não foi possível identificar tribunal e sistema na resposta.');

  const eventMap = new Map();
  for (const event of result.events) eventMap.set(String(event.number ?? event.externalId ?? ''), event);
  for (const event of result.incremental?.newEvents ?? []) {
    const key = String(event.number ?? event.externalId ?? '');
    if (!eventMap.has(key)) eventMap.set(key, event);
  }

  const processDigits = String(result.processNumber).replace(/\D/g, '');
  const documentMap = new Map();
  const eventDocuments = new Map();
  const addDocument = (raw, eventNumber, isUpdate = false) => {
    const externalId = String(raw.documentKey ?? raw.externalId ?? fallbackDocumentId({
      tribunal, system, processNumber: String(result.processNumber), eventNumber,
      label: raw.label, fileName: raw.fileName,
    }));
    const eventExternalId = eventNumber == null ? null : String(eventNumber);
    const status = retrievalStatus(raw.status ?? raw.retrievalStatus);
    const current = documentMap.get(externalId) ?? {
      externalId,
      eventExternalId,
      label: raw.label ?? null,
      fileName: raw.fileName || `${eventExternalId ?? 'documento'}_${raw.label || 'anexo'}`,
      mediaType: mediaType(raw),
      sizeBytes: Number.isInteger(raw.sizeBytes) && raw.sizeBytes >= 0 ? raw.sizeBytes : null,
      sha256: /^[a-f0-9]{64}$/i.test(raw.sha256 ?? '') ? raw.sha256.toLowerCase() : null,
      retrievalStatus: status,
      error: null,
    };
    if (isUpdate || !documentMap.has(externalId)) {
      current.retrievalStatus = status;
      if (raw.sizeBytes != null && Number.isInteger(raw.sizeBytes)) current.sizeBytes = raw.sizeBytes;
      if (/^[a-f0-9]{64}$/i.test(raw.sha256 ?? '')) current.sha256 = raw.sha256.toLowerCase();
      const message = safeErrorMessage(raw.lastError ?? raw.error?.message);
      current.error = message ? { code: 'DOCUMENT_RETRIEVAL_FAILED', message } : null;
    }
    documentMap.set(externalId, current);
    if (eventExternalId) {
      const ids = eventDocuments.get(eventExternalId) ?? new Set();
      ids.add(externalId);
      eventDocuments.set(eventExternalId, ids);
    }
  };

  for (const [eventNumber, event] of eventMap) {
    for (const document of event.documents ?? []) addDocument(document, eventNumber);
  }
  for (const document of result.incremental?.documentsUpdated ?? []) {
    const eventNumber = document.eventNumber == null ? null : String(document.eventNumber);
    const existing = [...documentMap.values()].find((item) => item.eventExternalId === eventNumber && item.fileName === document.fileName && item.label === (document.label ?? null));
    if (existing) {
      const message = safeErrorMessage(document.lastError ?? document.error?.message);
      existing.retrievalStatus = retrievalStatus(document.status ?? document.retrievalStatus);
      existing.error = message ? { code: 'DOCUMENT_RETRIEVAL_FAILED', message } : null;
      if (Number.isInteger(document.sizeBytes)) existing.sizeBytes = document.sizeBytes;
      if (/^[a-f0-9]{64}$/i.test(document.sha256 ?? '')) existing.sha256 = document.sha256.toLowerCase();
    } else {
      addDocument(document, eventNumber, true);
    }
  }

  const events = [...eventMap.entries()].map(([eventNumber, event]) => {
    const description = String(event.description ?? '').trim() || null;
    const title = String(event.title ?? description?.split(/\r?\n/, 1)[0] ?? 'Movimentação judicial').trim().slice(0, 1000);
    return {
      externalId: eventNumber,
      occurredAt: dateTime(event.occurredAt ?? event.date, timeZone),
      title,
      description,
      documentIds: [...(eventDocuments.get(eventNumber) ?? [])],
    };
  });

  const documents = [...documentMap.values()];
  const declaredDocumentCount = Number.isInteger(result.documentCount) ? result.documentCount : documents.length;
  const downloaded = documents.filter((document) => document.retrievalStatus === 'downloaded').length;
  const pending = documents.filter((document) => document.retrievalStatus === 'pending').length;
  const failed = documents.filter((document) => document.retrievalStatus === 'failed').length;
  const eventHistoryComplete = result.completeEventHistory === true && result.incremental?.completeEventHistory !== false;
  const documentCoverage = documents.length === declaredDocumentCount
    && documents.every((document) => document.retrievalStatus === 'downloaded')
    ? 'complete'
    : (result.documentCount == null && documents.length === 0 ? 'unknown' : 'partial');
  const eventCoverage = eventHistoryComplete ? 'complete' : 'partial';
  const syncStatus = boxRequest.status === 'failed'
    ? 'failed'
    : (eventCoverage === 'complete' && documentCoverage === 'complete' ? 'complete' : 'partial');
  const completedAt = dateTime(result.retrievedAt ?? boxRequest.updatedAt, timeZone);
  const startedAt = dateTime(boxRequest.acceptedAt ?? result.retrievedAt, timeZone);
  if (!completedAt || !startedAt) throw new TypeError('A resposta do adaptador não contém horários válidos para a sincronização.');

  return {
    contractVersion: '1.0',
    sync: {
      syncId: String(boxRequest.requestId ?? result.requestId ?? `sync_${processDigits}_${completedAt}`),
      status: syncStatus,
      startedAt,
      completedAt,
      cursor: result.incremental?.lastSeenEventNumber == null ? null : String(result.incremental.lastSeenEventNumber),
      coverage: { events: eventCoverage, documents: documentCoverage },
      counts: {
        events: events.length,
        documents: Math.max(declaredDocumentCount, documents.length),
        downloaded,
        pending,
        failed,
      },
    },
    process: {
      processNumber: String(result.processNumber),
      court: { tribunal, system, degree: target.degree ?? null },
      class: result.class ?? null,
      competence: result.competence ?? null,
      status: result.caseStatus ?? null,
      courtUnit: result.courtUnit ?? null,
      filedAt: dateTime(result.filedAt, timeZone),
      retrievedAt: completedAt,
    },
    events,
    documents,
  };
}
