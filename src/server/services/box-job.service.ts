import { z } from "zod";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible, caseVisibility } from "@/server/services/case.service";
import { audit } from "@/server/services/audit.service";
import { isValidCnj } from "@/lib/validation/br-documents";

const ONLINE_WINDOW_MS = 2 * 60_000;
const REQUEST_KEY = z.string().trim().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/);

async function activeRuntime(organizationId: string, apiKeyId?: string) {
  return db.boxLabRuntime.findFirst({
    where: {
      organizationId,
      ...(apiKeyId ? { apiKeyId } : {}),
      status: "online",
      sessionState: "authenticated",
      automaticTransfer: true,
      adapters: { has: "tjsp-eproc" },
      lastHeartbeatAt: { gte: new Date(Date.now() - ONLINE_WINDOW_MS) },
    },
    orderBy: { lastHeartbeatAt: "desc" },
  });
}

async function boundRuntime(organizationId: string, apiKeyId: string) {
  return db.boxLabRuntime.findFirst({
    where: {
      organizationId,
      apiKeyId,
      status: "online",
      adapters: { has: "tjsp-eproc" },
      lastHeartbeatAt: { gte: new Date(Date.now() - ONLINE_WINDOW_MS) },
    },
    orderBy: { lastHeartbeatAt: "desc" },
  });
}

/** First product pilot is deliberately office-scoped by its authenticated, online TJSP/eproc runtime. */
export async function createTjspEprocBoxJob(ctx: TenantContext, caseId: string, rawRequestKey: unknown) {
  assertCan(ctx, "cases:write");
  const requestKey = REQUEST_KEY.parse(rawRequestKey);
  const kase = await assertCaseVisible(ctx, caseId);
  const details = await db.case.findFirst({
    where: { id: kase.id, organizationId: ctx.organizationId, ...caseVisibility(ctx) },
    select: { id: true, number: true, court: true, courtSystem: true, deletedAt: true },
  });
  if (!details || details.deletedAt) throw new NotFoundError("Processo não encontrado.");
  if (!details.number || !isValidCnj(details.number)) throw new ValidationError("Este processo não tem um número CNJ válido para consultar no tribunal.");
  if (details.court?.toUpperCase() !== "TJSP" || details.courtSystem?.toLowerCase() !== "eproc") {
    throw new ConflictError("O piloto disponível neste momento atende processos TJSP/eproc.");
  }
  const runtime = await activeRuntime(ctx.organizationId);
  if (!runtime) throw new ConflictError("O runtime TJSP/eproc deste escritório está offline, sem sessão autenticada ou sem envio automático habilitado.");
  const existing = await db.boxJob.findUnique({ where: { organizationId_requestKey: { organizationId: ctx.organizationId, requestKey } } });
  if (existing) {
    if (existing.caseId !== caseId) throw new ConflictError("Esta chave de solicitação já foi usada em outro processo.");
    return existing;
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`box-job:${ctx.organizationId}:${caseId}`}))`;
    const active = await tx.boxJob.findFirst({ where: { organizationId: ctx.organizationId, caseId, status: { in: ["QUEUED", "RUNNING"] } } });
    if (active) return active;
    const job = await tx.boxJob.create({
      data: {
        organizationId: ctx.organizationId,
        caseId,
        runtimeId: runtime.id,
        requestKey,
        createdById: ctx.userId,
        status: "QUEUED",
        message: "Solicitação recebida pelo LegalOS; aguardando o worker TJSP/eproc.",
        progress: { stage: "queued", target: "TJSP/eproc", readOnly: true },
      },
    });
    await audit({
      action: "box.job.create",
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      resourceType: "box_job",
      resourceId: job.id,
      metadata: { caseId, target: "TJSP/eproc", operation: "process.lookup", readOnly: true },
      meta: ctx.meta,
    }, tx);
    return job;
  });
}

export async function getBoxJob(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:read");
  const job = await db.boxJob.findFirst({
    where: { id, organizationId: ctx.organizationId, caseRecord: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } },
    select: { id: true, caseId: true, status: true, attempts: true, progress: true, message: true, errorCode: true, startedAt: true, finishedAt: true, createdAt: true, updatedAt: true },
  });
  if (!job) throw new NotFoundError("Job de consulta não encontrado.");
  return job;
}

export async function getLatestBoxJobForCase(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  return db.boxJob.findFirst({
    where: { organizationId: ctx.organizationId, caseId },
    orderBy: { createdAt: "desc" },
    select: { id: true, caseId: true, status: true, attempts: true, progress: true, message: true, errorCode: true, startedAt: true, finishedAt: true, createdAt: true, updatedAt: true },
  });
}

export async function claimBoxJob(organizationId: string, apiKeyId: string) {
  const runtime = await activeRuntime(organizationId, apiKeyId);
  if (!runtime) return null;
  const staleBefore = new Date(Date.now() - 45 * 60_000);
  await db.boxJob.updateMany({
    where: { organizationId, runtimeId: runtime.id, status: "RUNNING", startedAt: { lt: staleBefore }, attempts: { gte: 3 } },
    data: { status: "FAILED", message: "O worker foi interrompido repetidamente antes de concluir o job.", errorCode: "WORKER_INTERRUPTED", finishedAt: new Date() },
  });
  await db.boxJob.updateMany({
    where: { organizationId, runtimeId: runtime.id, status: "RUNNING", startedAt: { lt: staleBefore }, attempts: { lt: 3 } },
    data: { status: "QUEUED", message: "A execução anterior foi interrompida; o job voltou à fila para nova tentativa.", startedAt: null },
  });
  // A conditional update makes claiming safe when two worker loops poll at once.
  for (let attempt = 0; attempt < 3; attempt++) {
    const candidate = await db.boxJob.findFirst({
      where: { organizationId, runtimeId: runtime.id, status: "QUEUED" },
      orderBy: { createdAt: "asc" },
      include: { caseRecord: { select: { id: true, number: true, court: true, courtSystem: true } } },
    });
    if (!candidate) return null;
    const now = new Date();
    const claimed = await db.boxJob.updateMany({
      where: { id: candidate.id, organizationId, runtimeId: runtime.id, status: "QUEUED" },
      data: { status: "RUNNING", attempts: { increment: 1 }, startedAt: now, finishedAt: null, message: "Worker TJSP/eproc iniciou a consulta.", progress: { stage: "running", target: "TJSP/eproc", readOnly: true } },
    });
    if (claimed.count === 1) {
      return { id: candidate.id, caseId: candidate.caseRecord.id, processNumber: candidate.caseRecord.number, target: "TJSP/eproc", operation: "process.lookup" };
    }
  }
  return null;
}

const workerUpdateSchema = z.object({
  status: z.enum(["RUNNING", "SUCCEEDED", "PARTIAL", "FAILED", "NEEDS_USER"]),
  message: z.string().trim().min(1).max(500),
  errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/).nullable().optional(),
  progress: z.object({ stage: z.string().max(40).optional(), events: z.number().int().nonnegative().optional(), documents: z.number().int().nonnegative().optional(), transferredDocuments: z.number().int().nonnegative().optional(), failedDocuments: z.number().int().nonnegative().optional() }).strict().optional(),
}).strict();

export async function updateBoxJobFromWorker(organizationId: string, apiKeyId: string, jobId: string, raw: unknown) {
  const runtime = await boundRuntime(organizationId, apiKeyId);
  if (!runtime) throw new ConflictError("Este runtime não está autorizado ou ficou offline.");
  const parsed = workerUpdateSchema.safeParse(raw);
  if (!parsed.success) throw new ValidationError("Atualização de job inválida.");
  const input = parsed.data;
  const terminal = ["SUCCEEDED", "PARTIAL", "FAILED", "NEEDS_USER"].includes(input.status);
  const changed = await db.boxJob.updateMany({
    where: { id: jobId, organizationId, runtimeId: runtime.id, status: { in: ["QUEUED", "RUNNING"] } },
    data: {
      status: input.status,
      message: input.message,
      errorCode: input.errorCode ?? null,
      progress: { stage: input.progress?.stage ?? input.status.toLowerCase(), ...(input.progress?.events !== undefined ? { events: input.progress.events } : {}), ...(input.progress?.documents !== undefined ? { documents: input.progress.documents } : {}), ...(input.progress?.transferredDocuments !== undefined ? { transferredDocuments: input.progress.transferredDocuments } : {}), ...(input.progress?.failedDocuments !== undefined ? { failedDocuments: input.progress.failedDocuments } : {}), readOnly: true },
      ...(terminal ? { finishedAt: new Date() } : {}),
    },
  });
  if (changed.count !== 1) throw new NotFoundError("Job não encontrado para este runtime ou já encerrado.");
  return { ok: true };
}
