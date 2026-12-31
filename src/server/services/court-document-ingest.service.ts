import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { DISK_FLOOR_MESSAGE, hasDiskRoom } from "@/lib/storage/disk-guard";
import { deleteObject, putObject } from "@/lib/storage/local-storage";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible } from "./case.service";
import { assertStorageAvailable } from "./plan.service";
import { ALLOWED_TYPES, classifyFile, sanitizeFileName } from "./document.service";
import { audit } from "./audit.service";

const manifestEntrySchema = z.object({
  externalId: z.string().min(1).max(300),
  eventExternalId: z.string().min(1).max(300).nullable(),
  label: z.string().max(300).nullable(),
  fileName: z.string().min(1).max(500),
  mediaType: z.string().max(200).nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  retrievalStatus: z.enum(["downloaded", "pending", "failed", "not_available"]),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});

/** Formatos que só chegam pelo tribunal (o envio manual continua restrito à lista do sistema). Saem só como download. */
const COURT_ONLY_MIME: Record<string, string> = { tif: "image/tiff", heic: "image/heic", webm: "video/webm", avi: "video/x-msvideo", zip: "application/zip", rtf: "application/rtf" };

/** Sem limite de tamanho nem recusa de formato: a peça é a do tribunal. O tipo MIME continua sendo definido por nós. */
export function classifyCourtFile(fileName: string, bytes: Buffer): { name: string; mime: string } {
  const name = sanitizeFileName(fileName);
  const ext = name.split(".").pop()!.toLowerCase();
  if (!ALLOWED_TYPES[ext] && bytes.length) return { name, mime: COURT_ONLY_MIME[ext] ?? "application/octet-stream" };
  // Há PDF com lixo antes do cabeçalho (os leitores aceitam nos primeiros 1024 bytes, e o adaptador também): a
  // conferência começa no cabeçalho, mas o arquivo é guardado inteiro.
  const header = ext === "pdf" ? bytes.subarray(0, 1024).indexOf("%PDF-") : -1;
  try {
    return classifyFile(name, header > 0 ? bytes.subarray(header) : bytes, Number.POSITIVE_INFINITY);
  } catch (error) {
    // Rótulo do tribunal que não bate com o conteúdo (ex.: texto em UTF-16): guarda só para download. PDF continua
    // exigindo o cabeçalho (senão uma página de erro entraria no lugar da peça).
    if (ext === "pdf" || !bytes.length) throw error;
    return { name, mime: "application/octet-stream" };
  }
}

/** Saves one verified court attachment and links it to its already-ingested event. */
export async function ingestCourtDocument(ctx: TenantContext, syncId: string, externalDocumentId: string, bytes: Buffer) {
  assertCan(ctx, "cases:write");
  assertCan(ctx, "documents:write");

  const sync = await db.courtSync.findFirst({
    where: { id: syncId, organizationId: ctx.organizationId },
    select: { id: true, caseId: true, source: true, documentManifest: true },
  });
  if (!sync) throw new NotFoundError("Sincronização não encontrada.");
  await assertCaseVisible(ctx, sync.caseId);

  const manifestParsed = z.array(manifestEntrySchema).safeParse(sync.documentManifest);
  if (!manifestParsed.success) throw new ConflictError("O manifesto desta sincronização está inválido.");
  const entry = manifestParsed.data.find((item) => item.externalId === externalDocumentId);
  if (!entry) throw new NotFoundError("Documento não consta no manifesto desta sincronização.");
  if (entry.retrievalStatus !== "downloaded") throw new ConflictError("O adaptador ainda não capturou este arquivo no tribunal.");
  if (entry.sha256 === null || entry.sizeBytes === null) throw new ConflictError("O manifesto não contém hash e tamanho para validar o arquivo.");
  if (bytes.length !== entry.sizeBytes) throw new ValidationError("O tamanho do arquivo recebido não corresponde ao manifesto.");

  const file = classifyCourtFile(entry.fileName, bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== entry.sha256) throw new ValidationError("O SHA-256 do arquivo recebido não corresponde ao manifesto.");

  await assertStorageAvailable(ctx.organizationId, bytes.length);
  const storageKey = `${ctx.organizationId}/${randomUUID()}`;
  if (!(await hasDiskRoom(bytes.length))) throw new ConflictError(DISK_FLOOR_MESSAGE);
  await putObject(storageKey, bytes);

  const externalKey = `court:${sync.source}:${sync.caseId}:${entry.externalId}`;
  try {
    const saved = await db.$transaction(async (tx) => {
      const existing = await tx.document.findUnique({
        where: { organizationId_externalKey: { organizationId: ctx.organizationId, externalKey } },
        select: { id: true, caseId: true, currentVersion: true, sha256: true, storageKey: true },
      });
      if (existing && existing.caseId !== sync.caseId) throw new ConflictError("A identidade deste documento já está vinculada a outro processo.");

      let documentId: string;
      let created = false;
      let reusedFile = false;
      if (existing && existing.sha256 === sha256) {
        documentId = existing.id;
        reusedFile = true;
      } else if (existing) {
        const nextVersion = existing.currentVersion + 1;
        await tx.document.update({
          where: { id: existing.id },
          data: { name: file.name, mimeType: file.mime, sizeBytes: bytes.length, sha256, storageKey, currentVersion: nextVersion, deletedAt: null },
        });
        await tx.documentVersion.create({
          data: { organizationId: ctx.organizationId, documentId: existing.id, version: nextVersion, fileName: file.name, mimeType: file.mime, sizeBytes: bytes.length, sha256, storageKey, source: "COURT", uploadedById: ctx.userId, note: `Atualizado pelo tribunal (${sync.source}).` },
        });
        documentId = existing.id;
      } else {
        const document = await tx.document.create({
          data: {
            organizationId: ctx.organizationId,
            caseId: sync.caseId,
            name: file.name,
            mimeType: file.mime,
            sizeBytes: bytes.length,
            sha256,
            storageKey,
            uploadedById: ctx.userId,
            category: "OUTROS",
            description: entry.label ? `Documento capturado do tribunal: ${entry.label}` : `Documento capturado do tribunal (${sync.source}).`,
            externalKey,
          },
          select: { id: true },
        });
        await tx.documentVersion.create({
          data: { organizationId: ctx.organizationId, documentId: document.id, version: 1, fileName: file.name, mimeType: file.mime, sizeBytes: bytes.length, sha256, storageKey, source: "COURT", uploadedById: ctx.userId },
        });
        documentId = document.id;
        created = true;
      }

      let linkedEvent = false;
      if (entry.eventExternalId) {
        const event = await tx.caseEvent.findUnique({
          where: { organizationId_caseId_externalKey: { organizationId: ctx.organizationId, caseId: sync.caseId, externalKey: `court:${sync.source}:${entry.eventExternalId}` } },
          select: { id: true },
        });
        if (!event) throw new ConflictError("O evento relacionado ainda não foi importado.");
        await tx.caseEventDocument.createMany({
          data: [{ organizationId: ctx.organizationId, caseId: sync.caseId, caseEventId: event.id, documentId }],
          skipDuplicates: true,
        });
        linkedEvent = true;
      }

      await audit({
        action: "document.court_capture",
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        resourceType: "document",
        resourceId: documentId,
        metadata: { source: sync.source, externalDocumentId: entry.externalId, size: bytes.length, mime: file.mime, linkedEvent },
        meta: ctx.meta,
      }, tx);
      return { documentId, created, linkedEvent, reusedFile, sha256, sizeBytes: bytes.length };
    });
    if (saved.reusedFile) await deleteObject(storageKey);
    return saved;
  } catch (error) {
    await deleteObject(storageKey);
    throw error;
  }
}
