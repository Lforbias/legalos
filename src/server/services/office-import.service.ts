/**
 * Importa a pasta de clientes que o escritório já usava no Drive (ÁREA / NOME DO CLIENTE / arquivos) para os Documentos
 * do cliente de mesmo nome. De lá o envio automático leva para a pasta do LegalOS. A pasta antiga só é lida.
 * Cada arquivo entra uma vez só: `documents.external_key = drive:<id>` (vale também para o que foi apagado depois).
 */
import { statfs } from "node:fs/promises";
import { db } from "@/lib/db/client";
import { downloadFile, listChildren, parseDriveFolder, DriveError, GOOGLE_DOC_MIME, GOOGLE_FOLDER_MIME, MAX_DRIVE_BYTES, type FetchFn } from "@/lib/google/drive";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { classifyFile, storeNewDocument } from "./document.service";
import { accessForOrg } from "./google-drive.service";
import { assertMfaEnabled } from "./mfa.service";
import { resolveTenantContext } from "./tenant.service";

const DEPTH = 5;
/** Abaixo disso a importação para: disco cheio derruba o sistema inteiro. */
const minFreeBytes = () => Number(process.env.OFFICE_IMPORT_MIN_FREE_MB ?? 4096) * 1024 ** 2;

const assertOwner = (ctx: TenantContext) => {
  if (!ctx.isOwner) throw new ForbiddenError("importação da pasta de clientes (só o dono do escritório)");
};
export const nameKey = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

async function freeBytes() {
  const s = await statfs(process.env.STORAGE_DIR ?? process.cwd()).catch(() => null);
  return s ? s.bavail * s.bsize : Number.MAX_SAFE_INTEGER;
}

/** Começa (ou recomeça) a importação. Recomeçar passa de novo por todas as pastas e só traz o que falta. */
export async function startOfficeImport(ctx: TenantContext, link: string): Promise<void> {
  assertOwner(ctx);
  await assertMfaEnabled(ctx.userId);
  const org = ctx.organizationId;
  const parsed = parseDriveFolder(link);
  if (!parsed) throw new ValidationError("Cole o link da pasta de clientes no Google Drive.", { folder: ["Link inválido."] });
  if (!(await db.googleIntegration.findUnique({ where: { organizationId: org }, select: { organizationId: true } }))) throw new NotFoundError("Cadastre as credenciais do Google primeiro.");
  await db.officeFolder.deleteMany({ where: { organizationId: org } });
  await db.googleIntegration.update({ where: { organizationId: org }, data: { sourceFolderId: parsed.id, importById: ctx.userId, importUntil: null, lastError: null } });
  await audit({ action: "google.office_import_start", organizationId: org, userId: ctx.userId, resourceType: "google_integration", resourceId: org, meta: ctx.meta });
}

export async function stopOfficeImport(ctx: TenantContext): Promise<void> {
  assertOwner(ctx);
  await db.googleIntegration.updateMany({ where: { organizationId: ctx.organizationId }, data: { importById: null } });
  await audit({ action: "google.office_import_stop", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Importa uma pasta de cliente. Devolve falso se o tempo da rodada acabou no meio. */
async function importFolder(ctx: TenantContext, access: string, clientId: string, folder: { folderId: string; area: string }, stopAt: number, f: FetchFn, out: { officeFiles: number }) {
  const org = ctx.organizationId;
  const queue = [{ id: folder.folderId, prefix: "", depth: 0 }];
  let skipped = 0;
  while (queue.length) {
    const at = queue.shift()!;
    for (const x of await listChildren(access, at.id, f)) {
      if (x.mimeType === GOOGLE_FOLDER_MIME) {
        if (at.depth < DEPTH) queue.push({ id: x.id, prefix: `${at.prefix}${x.name}/`, depth: at.depth + 1 });
        continue;
      }
      const externalKey = `drive:${x.id}`;
      if (await db.document.findFirst({ where: { organizationId: org, externalKey }, select: { id: true } })) continue;
      const isDoc = x.mimeType === GOOGLE_DOC_MIME;
      // planilhas, apresentações e atalhos do Google não têm um arquivo para baixar
      if ((!isDoc && x.mimeType.startsWith("application/vnd.google-apps.")) || Number(x.size ?? 0) > MAX_DRIVE_BYTES) {
        skipped++;
        continue;
      }
      if (Date.now() >= stopAt) return false;
      if ((await freeBytes()) < minFreeBytes()) throw new ConflictError("Importação parada: pouco espaço livre no servidor.");
      try {
        const buffer = await downloadFile(access, x.id, isDoc, f);
        const { name, mime } = classifyFile(isDoc ? `${x.name}.docx` : x.name, buffer, MAX_DRIVE_BYTES);
        await storeNewDocument(ctx, { clientId }, { name, mime, buffer }, { category: null, description: `Importado do Drive: ${folder.area} / ${at.prefix}${x.name}`.slice(0, 1000), source: "UPLOAD", templateId: null, externalKey });
        out.officeFiles++;
      } catch (e) {
        // arquivo recusado não trava os outros; limite do Google e falta de espaço no plano param a rodada
        if (e instanceof ValidationError || (e instanceof DriveError && e.status !== 429 && (e.status === 403 || e.status === 404))) skipped++;
        else throw e;
      }
    }
  }
  await db.officeFolder.update({ where: { organizationId_folderId: { organizationId: org, folderId: folder.folderId } }, data: { doneAt: new Date(), skipped } });
  return true;
}

/** Uma rodada do agendador: descobre as pastas e importa enquanto houver tempo. */
export async function runOfficeImport(opts: { budgetMs?: number } = {}, f: FetchFn = fetch) {
  const out = { officeFiles: 0, officeFailures: 0 };
  const stopAt = Date.now() + (opts.budgetMs ?? 25_000);
  const rows = await db.googleIntegration.findMany({ where: { enabled: true, readGranted: true, refreshTokenEnc: { not: null }, sourceFolderId: { not: null }, importById: { not: null } }, select: { organizationId: true, sourceFolderId: true, importById: true } });
  for (const row of rows) {
    const org = row.organizationId;
    const claimed = await db.googleIntegration.updateMany({ where: { organizationId: org, OR: [{ importUntil: null }, { importUntil: { lt: new Date() } }] }, data: { importUntil: new Date(Date.now() + 5 * 60_000) } });
    if (!claimed.count) continue;
    try {
      const ctx = await resolveTenantContext(row.importById!, org);
      if (!ctx?.isOwner) continue;
      const { access } = await accessForOrg(org, f);
      if (!(await db.officeFolder.count({ where: { organizationId: org } }))) {
        const folders: { folderId: string; area: string; name: string }[] = [];
        for (const area of (await listChildren(access, row.sourceFolderId!, f)).filter((x) => x.mimeType === GOOGLE_FOLDER_MIME))
          for (const c of (await listChildren(access, area.id, f)).filter((x) => x.mimeType === GOOGLE_FOLDER_MIME)) folders.push({ folderId: c.id, area: area.name.trim(), name: c.name.trim() });
        if (!folders.length) throw new ConflictError("Nenhuma pasta de cliente encontrada. Confira o link e se a conta conectada enxerga a pasta.");
        await db.officeFolder.createMany({ data: folders.map((x) => ({ organizationId: org, ...x })), skipDuplicates: true });
      }
      const byName = new Map<string, string | null>();
      for (const c of await db.client.findMany({ where: { organizationId: org, deletedAt: null }, select: { id: true, name: true } })) byName.set(nameKey(c.name), byName.has(nameKey(c.name)) ? null : c.id);
      for (const folder of await db.officeFolder.findMany({ where: { organizationId: org, doneAt: null }, orderBy: [{ area: "asc" }, { name: "asc" }] })) {
        if (Date.now() >= stopAt) break;
        const clientId = byName.get(nameKey(folder.name));
        // sem cliente, ou dois clientes com o mesmo nome: não chuta
        if (!clientId) await db.officeFolder.update({ where: { organizationId_folderId: { organizationId: org, folderId: folder.folderId } }, data: { doneAt: new Date(), clientMissing: true } });
        else if (!(await importFolder(ctx, access, clientId, folder, stopAt, f, out))) break;
      }
      if (!(await db.officeFolder.count({ where: { organizationId: org, doneAt: null } }))) await db.googleIntegration.update({ where: { organizationId: org }, data: { importById: null } });
      await db.googleIntegration.update({ where: { organizationId: org }, data: { lastError: null } });
    } catch (e) {
      logger.warn("drive.office_import_failed", { organizationId: org, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
      await db.googleIntegration.update({ where: { organizationId: org }, data: { lastError: (e instanceof DriveError || e instanceof ConflictError ? e.message : "Falha ao importar a pasta de clientes.").slice(0, 300) } });
      out.officeFailures++;
    } finally {
      await db.googleIntegration.updateMany({ where: { organizationId: org }, data: { importUntil: null } });
    }
  }
  return out;
}

export async function officeImportStatus(ctx: TenantContext) {
  assertOwner(ctx);
  const org = ctx.organizationId;
  const [g, total, done, sum, files, missing] = await Promise.all([
    db.googleIntegration.findUnique({ where: { organizationId: org }, select: { sourceFolderId: true, readGranted: true, importById: true, lastError: true } }),
    db.officeFolder.count({ where: { organizationId: org } }),
    db.officeFolder.count({ where: { organizationId: org, doneAt: { not: null } } }),
    db.officeFolder.aggregate({ where: { organizationId: org }, _sum: { skipped: true } }),
    db.document.count({ where: { organizationId: org, externalKey: { startsWith: "drive:" }, deletedAt: null } }),
    db.officeFolder.findMany({ where: { organizationId: org, clientMissing: true }, select: { area: true, name: true }, orderBy: [{ area: "asc" }, { name: "asc" }], take: 300 }),
  ]);
  return { folderId: g?.sourceFolderId ?? null, readGranted: !!g?.readGranted, on: !!g?.importById, total, done, files, skipped: sum._sum.skipped ?? 0, missing: missing.map((x) => `${x.area} / ${x.name}`), lastError: g?.lastError ?? null };
}
