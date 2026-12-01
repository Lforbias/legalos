import { z } from "zod";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible, caseVisibility } from "./case.service";
import { audit } from "./audit.service";

const isoDate = z.string().datetime({ offset: true });
const contractSchema = z.object({
  contractVersion: z.literal("1.0"),
  sync: z.object({
    syncId: z.string().min(1).max(160),
    status: z.enum(["complete", "partial", "failed"]),
    startedAt: isoDate,
    completedAt: isoDate.nullable(),
    cursor: z.string().max(4096).nullable(),
    coverage: z.object({ events: z.enum(["complete", "partial", "unknown"]), documents: z.enum(["complete", "partial", "unknown"]) }).strict(),
    counts: z.object({ events: z.number().int().nonnegative(), documents: z.number().int().nonnegative(), downloaded: z.number().int().nonnegative(), pending: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }).strict(),
  }).strict(),
  process: z.object({
    processNumber: z.string().min(1).max(80),
    court: z.object({ tribunal: z.string().regex(/^[A-Z0-9]{2,12}$/), system: z.string().regex(/^[A-Z0-9_-]{2,24}$/), degree: z.string().max(24).nullable() }).strict(),
    class: z.string().max(300).nullable(),
    competence: z.string().max(300).nullable(),
    status: z.string().max(120).nullable(),
    courtUnit: z.string().max(500).nullable(),
    filedAt: isoDate.nullable(),
    retrievedAt: isoDate,
  }).strict(),
  events: z.array(z.object({
    externalId: z.string().min(1).max(300),
    occurredAt: isoDate.nullable(),
    title: z.string().min(1).max(1000),
    description: z.string().max(30000).nullable(),
    documentIds: z.array(z.string().min(1).max(300)).max(1000),
  }).strict()).max(10000),
  documents: z.array(z.object({
    externalId: z.string().min(1).max(300),
    eventExternalId: z.string().min(1).max(300).nullable(),
    label: z.string().max(300).nullable(),
    fileName: z.string().min(1).max(500),
    mediaType: z.string().max(200).nullable(),
    sizeBytes: z.number().int().nonnegative().nullable(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    retrievalStatus: z.enum(["downloaded", "pending", "failed", "not_available"]),
    error: z.object({ code: z.string().min(1).max(120), message: z.string().min(1).max(2000) }).strict().nullable(),
  }).strict()).max(10000),
}).strict();

export type CourtSyncContract = z.infer<typeof contractSchema>;

function digits(value: string) { return value.replace(/\D/g, ""); }

function safeDocumentManifest(documents: CourtSyncContract["documents"]) {
  return documents.map((doc) => ({
    ...doc,
    error: doc.error ? { ...doc.error, message: doc.error.message.replace(/https?:\/\/[^\s)]+/gi, "[URL removida]") } : null,
  }));
}

/**
 * Saves a normalized, read-only court result against an already existing case.
 * Event keys and receipt identity are scoped to the tenant and case. Document
 * metadata is retained as a retryable manifest; binaries are stored separately.
 */
export async function ingestCourtSync(ctx: TenantContext, requestedCaseId: string | null, input: unknown) {
  assertCan(ctx, "cases:write");

  const parsed = contractSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError("Resultado de sincronização inválido.", { result: ["O JSON não corresponde ao contrato judicial v1."] });
  const result = parsed.data;
  const candidates = requestedCaseId
    ? [{ id: (await assertCaseVisible(ctx, requestedCaseId)).id, number: result.process.processNumber }]
    : await db.case.findMany({
      where: { organizationId: ctx.organizationId, deletedAt: null, number: result.process.processNumber, ...caseVisibility(ctx) },
      select: { id: true, number: true },
      take: 2,
    });
  if (candidates.length === 0) throw new NotFoundError("Não encontrei um processo existente neste escritório com o número CNJ recebido.");
  if (candidates.length > 1) throw new ConflictError("Há mais de um processo com esse número neste escritório; envie o caseId para escolher o correto.");
  const caseId = candidates[0]!.id;
  await assertCaseVisible(ctx, caseId);
  const kase = await db.case.findFirst({
    where: { id: caseId, organizationId: ctx.organizationId, deletedAt: null },
    select: { number: true },
  });
  if (!kase) throw new ConflictError("O processo não está disponível neste escritório.");
  if (!kase.number || digits(kase.number) !== digits(result.process.processNumber)) {
    throw new ValidationError("O número do processo retornado pelo tribunal não corresponde ao processo selecionado.");
  }
  if (result.sync.counts.events !== result.events.length || result.sync.counts.documents !== result.documents.length) {
    throw new ValidationError("As contagens da sincronização não correspondem aos registros recebidos.");
  }
  if (result.sync.coverage.events === "complete" && result.sync.status === "failed") {
    throw new ValidationError("Uma sincronização com falha não pode declarar o histórico de eventos completo.");
  }

  const source = `${result.process.court.tribunal}:${result.process.court.system}`;
  const documentManifest = safeDocumentManifest(result.documents);
  const documentIds = new Set(result.documents.map((doc) => doc.externalId));
  for (const event of result.events) {
    for (const id of event.documentIds) {
      if (!documentIds.has(id)) throw new ValidationError("Um evento referencia um documento ausente do manifesto.");
    }
  }
  for (const doc of result.documents) {
    if (doc.eventExternalId && !result.events.some((event) => event.externalId === doc.eventExternalId)) {
      throw new ValidationError("Um documento referencia um evento ausente da sincronização.");
    }
  }

  const retrievedAt = new Date(result.process.retrievedAt);
  const receipt = await db.$transaction(async (tx) => {
    let insertedEvents = 0;
    let updatedEvents = 0;
    for (const event of result.events) {
      const externalKey = `court:${source}:${event.externalId}`;
      const data = {
        source: "IMPORTED" as const,
        kind: "COURT_MOVEMENT",
        title: event.title,
        description: event.occurredAt === null
          ? ["Data do evento não informada pelo tribunal.", event.description].filter(Boolean).join(" ")
          : event.description,
        occurredAt: new Date(event.occurredAt ?? result.process.retrievedAt),
      };
      const existing = await tx.caseEvent.findUnique({
        where: { organizationId_caseId_externalKey: { organizationId: ctx.organizationId, caseId, externalKey } },
        select: { id: true },
      });
      await tx.caseEvent.upsert({
        where: { organizationId_caseId_externalKey: { organizationId: ctx.organizationId, caseId, externalKey } },
        create: { organizationId: ctx.organizationId, caseId, externalKey, createdById: ctx.userId, ...data },
        update: data,
      });
      if (existing) updatedEvents += 1;
      else insertedEvents += 1;
    }

    const saved = await tx.courtSync.upsert({
      where: { organizationId_caseId_source_externalSyncId: { organizationId: ctx.organizationId, caseId, source, externalSyncId: result.sync.syncId } },
      create: {
        organizationId: ctx.organizationId,
        caseId,
        source,
        externalSyncId: result.sync.syncId,
        contractVersion: result.contractVersion,
        status: result.sync.status,
        eventsCoverage: result.sync.coverage.events,
        documentsCoverage: result.sync.coverage.documents,
        cursor: result.sync.cursor,
        counts: result.sync.counts,
        processMetadata: result.process,
        documentManifest,
        startedAt: new Date(result.sync.startedAt),
        completedAt: result.sync.completedAt ? new Date(result.sync.completedAt) : null,
        retrievedAt,
        createdById: ctx.userId,
      },
      update: {
        status: result.sync.status,
        eventsCoverage: result.sync.coverage.events,
        documentsCoverage: result.sync.coverage.documents,
        cursor: result.sync.cursor,
        counts: result.sync.counts,
        processMetadata: result.process,
        documentManifest,
        startedAt: new Date(result.sync.startedAt),
        completedAt: result.sync.completedAt ? new Date(result.sync.completedAt) : null,
        retrievedAt,
      },
      select: { id: true },
    });
    return { id: saved.id, insertedEvents, updatedEvents, documentMetadataRetained: result.documents.length };
  });

  await audit({
    action: "court.sync_ingest",
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    resourceType: "case",
    resourceId: caseId,
    metadata: { source, syncId: result.sync.syncId, status: result.sync.status, ...receipt },
    meta: ctx.meta,
  });
  return receipt;
}
