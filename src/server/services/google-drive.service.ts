import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { buildAuthUrl, downloadFile, DriveError, ensureFolder, exchangeCode, getWritableDriveFolder, isConvertible, parseDriveFolder, refreshAccessToken, revokeToken, updateFileContent, uploadFile, type FetchFn } from "@/lib/google/drive";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { certKey, openBytes, sealBytes } from "@/lib/security/pfx";
import { getObjectStream } from "@/lib/storage/local-storage";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertMfaEnabled } from "./mfa.service";
import { addDocumentVersion, loadDocumentChecked } from "./document.service";

/**
 * 3.0-F3b — Google Drive/Docs OPCIONAL e POR ESCRITÓRIO.
 * Nada de chave global: o escritório cadastra o próprio Client ID/Secret (criado no Google Cloud dele), o secret e o token
 * ficam cifrados, o escopo é só `drive.file` e há liga/desliga. Processos sigilosos nunca vão para o Drive.
 */

function requireKey(): Buffer {
  const k = certKey();
  if (!k) throw new ConflictError("O cofre não está configurado neste sistema (falta CERT_ENCRYPTION_KEY).");
  return k;
}

export const redirectUri = () => `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}/api/integrations/google/callback`;
const wrap = (e: unknown): never => {
  if (e instanceof DriveError) throw new ConflictError(e.message);
  throw e;
};

async function load(organizationId: string) {
  return db.googleIntegration.findUnique({ where: { organizationId } });
}
const secretOf = (row: { clientSecretEnc: string }) => openBytes(row.clientSecretEnc, requireKey()).toString("utf8");

// ---------------- configuração (administrador de integrações) ----------------

export async function getDriveSettings(ctx: TenantContext) {
  assertCan(ctx, "integrations:manage");
  const g = await load(ctx.organizationId);
  return { vault: !!certKey(), redirectUri: redirectUri(), hasCredentials: !!g, clientId: g?.clientId ?? "", connected: !!g?.refreshTokenEnc, enabled: !!g?.enabled && !!g?.refreshTokenEnc, folderName: g?.folderName ?? "LegalOS", connectedAt: g?.connectedAt ?? null, lastError: g?.lastError ?? null };
}

export async function saveDriveCredentials(ctx: TenantContext, input: { clientId: string; clientSecret: string; folderName?: string | null }) {
  assertCan(ctx, "integrations:manage");
  const key = requireKey();
  await assertMfaEnabled(ctx.userId);
  const clientId = input.clientId.trim();
  const clientSecret = input.clientSecret.trim();
  const folderName = (input.folderName ?? "").trim() || "LegalOS";
  if (!/^[\w.-]{10,200}$/.test(clientId)) throw new ValidationError("Client ID inválido.", { clientId: ["Cole o Client ID do Google Cloud."] });
  if (clientSecret.length < 8 || clientSecret.length > 200) throw new ValidationError("Client Secret inválido.", { clientSecret: ["Cole o Client Secret do Google Cloud."] });
  if (folderName.length > 80 || /[\\/]/.test(folderName)) throw new ValidationError("Nome de pasta inválido.", { folderName: ["Até 80 caracteres, sem barras."] });
  const existing = await load(ctx.organizationId);
  const changed = !existing || existing.clientId !== clientId;
  const data = { clientId, clientSecretEnc: sealBytes(Buffer.from(clientSecret, "utf8"), key), folderName, lastError: null, ...(changed ? { refreshTokenEnc: null, folderId: null, enabled: false, connectedAt: null, connectedById: null } : {}) };
  await db.googleIntegration.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data }, update: data });
  await audit({ action: "google.credentials_save", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, metadata: { reconnectNeeded: changed }, meta: ctx.meta });
}

export async function setDriveEnabled(ctx: TenantContext, enabled: boolean) {
  assertCan(ctx, "integrations:manage");
  const g = await load(ctx.organizationId);
  if (!g) throw new NotFoundError("Cadastre as credenciais do Google primeiro.");
  if (enabled && !g.refreshTokenEnc) throw new ConflictError("Conecte a conta Google antes de ligar.");
  await db.googleIntegration.update({ where: { organizationId: ctx.organizationId }, data: { enabled } });
  await audit({ action: enabled ? "google.enable" : "google.disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Desconecta: revoga o token no Google (melhor esforço), apaga o token daqui e desliga. Os arquivos já enviados continuam no Drive. */
export async function disconnectDrive(ctx: TenantContext, f: FetchFn = fetch) {
  assertCan(ctx, "integrations:manage");
  await assertMfaEnabled(ctx.userId);
  const g = await load(ctx.organizationId);
  if (!g) throw new NotFoundError("Integração não cadastrada.");
  if (g.refreshTokenEnc) await revokeToken(openBytes(g.refreshTokenEnc, requireKey()).toString("utf8"), f);
  await db.googleIntegration.update({ where: { organizationId: ctx.organizationId }, data: { refreshTokenEnc: null, enabled: false, folderId: null, connectedAt: null, connectedById: null } });
  await audit({ action: "google.disconnect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Apaga tudo (credenciais e token). Revoga antes, se estiver conectado. */
export async function deleteDriveIntegration(ctx: TenantContext, f: FetchFn = fetch) {
  assertCan(ctx, "integrations:manage");
  await assertMfaEnabled(ctx.userId);
  const g = await load(ctx.organizationId);
  if (!g) throw new NotFoundError("Integração não cadastrada.");
  if (g.refreshTokenEnc) await revokeToken(openBytes(g.refreshTokenEnc, requireKey()).toString("utf8"), f);
  await db.googleIntegration.delete({ where: { organizationId: ctx.organizationId } });
  await audit({ action: "google.delete", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

// ---------------- consentimento (OAuth) ----------------

const STATE_TTL_MS = 10 * 60_000;
const sign = (payload: string) => createHmac("sha256", requireKey()).update(`google-state:${payload}`).digest("base64url");

export function makeState(ctx: Pick<TenantContext, "organizationId" | "userId">, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ o: ctx.organizationId, u: ctx.userId, e: now + STATE_TTL_MS, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readState(state: string, now = Date.now()): { organizationId: string; userId: string } | null {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const j = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { o: string; u: string; e: number };
    return j.e > now ? { organizationId: j.o, userId: j.u } : null;
  } catch {
    return null;
  }
}

export async function startDriveConnect(ctx: TenantContext): Promise<{ url: string }> {
  assertCan(ctx, "integrations:manage");
  await assertMfaEnabled(ctx.userId);
  const g = await load(ctx.organizationId);
  if (!g) throw new NotFoundError("Cadastre o Client ID e o Client Secret primeiro.");
  return { url: buildAuthUrl({ clientId: g.clientId, redirectUri: redirectUri(), state: makeState(ctx), read: !!g.sourceFolderId }) };
}

export async function finishDriveConnect(ctx: TenantContext, input: { state: string; code: string }, f: FetchFn = fetch) {
  assertCan(ctx, "integrations:manage");
  const st = readState(input.state);
  if (!st || st.organizationId !== ctx.organizationId || st.userId !== ctx.userId) throw new ValidationError("Pedido de conexão inválido ou expirado. Tente conectar de novo.");
  const g = await load(ctx.organizationId);
  if (!g) throw new NotFoundError("Cadastre as credenciais primeiro.");
  try {
    const t = await exchangeCode({ clientId: g.clientId, clientSecret: secretOf(g), code: input.code, redirectUri: redirectUri() }, f);
    const folderId = await ensureFolder(t.accessToken, g.folderName, f);
    await db.googleIntegration.update({ where: { organizationId: ctx.organizationId }, data: { refreshTokenEnc: sealBytes(Buffer.from(t.refreshToken, "utf8"), requireKey()), folderId, connectedAt: new Date(), connectedById: ctx.userId, lastError: null, readGranted: t.read } });
  } catch (e) {
    if (e instanceof DriveError) await db.googleIntegration.update({ where: { organizationId: ctx.organizationId }, data: { lastError: e.message.slice(0, 300) } });
    wrap(e);
  }
  await audit({ action: "google.connect", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

// ---------------- uso nos documentos ----------------

/** Qualquer membro com acesso a documentos pode saber se o Drive está ligado (sem detalhes). */
export async function driveEnabled(ctx: TenantContext): Promise<boolean> {
  const g = await load(ctx.organizationId);
  return !!g?.enabled && !!g.refreshTokenEnc;
}

async function accessFor(ctx: TenantContext, f: FetchFn) {
  return accessForOrg(ctx.organizationId, f);
}

export async function accessForOrg(organizationId: string, f: FetchFn) {
  const g = await load(organizationId);
  if (!g?.enabled || !g.refreshTokenEnc) throw new ConflictError("O Google Drive não está ligado neste escritório.");
  try {
    const access = await refreshAccessToken({ clientId: g.clientId, clientSecret: secretOf(g), refreshToken: openBytes(g.refreshTokenEnc, requireKey()).toString("utf8") }, f);
    return { g, access };
  } catch (e) {
    if (e instanceof DriveError) await db.googleIntegration.update({ where: { organizationId }, data: { lastError: e.message.slice(0, 300) } });
    return wrap(e);
  }
}

export async function getClientDriveFolder(ctx: TenantContext, clientId: string) {
  assertCan(ctx, "documents:read");
  assertCan(ctx, "clients:read");
  return db.clientDriveFolder.findFirst({
    where: { clientId, client: { organizationId: ctx.organizationId, deletedAt: null } },
    select: { folderId: true, name: true, resourceKey: true },
  });
}

export async function setClientDriveFolder(ctx: TenantContext, clientId: string, input: string | null, f: FetchFn = fetch) {
  assertCan(ctx, "integrations:manage");
  assertCan(ctx, "documents:write");
  assertCan(ctx, "clients:read");
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");

  let folder: { folderId: string; name: string; resourceKey: string | null } | null = null;
  if (input !== null) {
    const parsed = parseDriveFolder(input);
    if (!parsed) throw new ValidationError("Informe o link ou o ID de uma pasta do Google Drive.");
    const { access } = await accessFor(ctx, f);
    try {
      const name = await getWritableDriveFolder(access, parsed, f);
      folder = { name, folderId: parsed.id, resourceKey: parsed.resourceKey };
    } catch (e) {
      if (e instanceof DriveError && (e.status === 403 || e.status === 404)) {
        throw new ConflictError("A integração não tem acesso a esta pasta. Use uma pasta já autorizada para o LegalOS e confira se a conta conectada pode adicionar arquivos.");
      }
      return wrap(e);
    }
  }

  await db.$transaction(async (tx) => {
    if (folder) await tx.clientDriveFolder.upsert({ where: { clientId }, create: { clientId, ...folder }, update: folder });
    else await tx.clientDriveFolder.deleteMany({ where: { clientId } });
    await audit({
      action: folder ? "google.client_folder_link" : "google.client_folder_unlink",
      organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client", resourceId: clientId, meta: ctx.meta,
    }, tx);
  });
}

export async function createClientDriveFolder(ctx: TenantContext, clientId: string, f: FetchFn = fetch) {
  assertCan(ctx, "integrations:manage");
  assertCan(ctx, "documents:write");
  assertCan(ctx, "clients:read");
  const client = await db.client.findFirst({
    where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null },
    select: { id: true, name: true, driveFolder: { select: { folderId: true, name: true, resourceKey: true } } },
  });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  if (client.driveFolder) return client.driveFolder;

  const { g, access } = await accessFor(ctx, f);
  try {
    const rootId = g.folderId ?? await ensureFolder(access, g.folderName, f);
    if (!g.folderId) await db.googleIntegration.update({ where: { organizationId: ctx.organizationId }, data: { folderId: rootId } });
    return await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`drive-client:${ctx.organizationId}:${client.id}`}, 0))`;
      const existing = await tx.clientDriveFolder.findUnique({ where: { clientId }, select: { folderId: true, name: true, resourceKey: true } });
      if (existing) return existing;
      const folderId = await ensureFolder(access, client.name, f, { parentId: rootId, id: client.id });
      const folder = { folderId, name: client.name, resourceKey: null };
      await tx.clientDriveFolder.create({ data: { clientId, ...folder } });
      await audit({
        action: "google.client_folder_create",
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        resourceType: "client",
        resourceId: clientId,
        meta: ctx.meta,
      }, tx);
      return folder;
    }, { timeout: 30_000 });
  } catch (e) {
    return wrap(e);
  }
}

async function readStored(key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const reader = (await getObjectStream(key)).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function assertSendable(ctx: TenantContext, documentId: string) {
  assertCan(ctx, "documents:write");
  const doc = await loadDocumentChecked(ctx, documentId);
  if (!doc.caseId && !doc.clientId) throw new ConflictError("Vincule o documento a um cliente ou processo antes de enviar ao Google Drive.");
  if (doc.caseId) {
    const c = await db.case.findFirst({ where: { id: doc.caseId, organizationId: ctx.organizationId }, select: { confidential: true } });
    if (c?.confidential) throw new ConflictError("Documentos de processos sigilosos não vão para o Google Drive.");
  }
  return doc;
}

export async function getDocumentDriveLink(ctx: TenantContext, documentId: string) {
  assertCan(ctx, "documents:read");
  await loadDocumentChecked(ctx, documentId);
  return db.documentDriveLink.findFirst({ where: { documentId, organizationId: ctx.organizationId } });
}

// ---------------- pastas: LegalOS / Cliente / Processo ----------------

type Integration = NonNullable<Awaited<ReturnType<typeof load>>>;
type Parent = { id: string; resourceKey: string | null };

const lockKey = (kind: string, organizationId: string, id: string) => Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${kind}:${organizationId}:${id}`}, 0))`;

export async function rootFolder(g: Integration, access: string, f: FetchFn): Promise<string> {
  if (g.folderId) return g.folderId;
  const id = await ensureFolder(access, g.folderName, f);
  await db.googleIntegration.update({ where: { organizationId: g.organizationId }, data: { folderId: id } });
  g.folderId = id;
  return id;
}

async function clientFolder(g: Integration, access: string, clientId: string, f: FetchFn): Promise<Parent | null> {
  const organizationId = g.organizationId;
  const client = await db.client.findFirst({ where: { id: clientId, organizationId, deletedAt: null }, select: { id: true, name: true, driveFolder: { select: { folderId: true, resourceKey: true } } } });
  if (!client) return null;
  if (client.driveFolder) return { id: client.driveFolder.folderId, resourceKey: client.driveFolder.resourceKey };
  const rootId = await rootFolder(g, access, f);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw(lockKey("drive-client", organizationId, client.id));
    const existing = await tx.clientDriveFolder.findUnique({ where: { clientId }, select: { folderId: true, resourceKey: true } });
    if (existing) return { id: existing.folderId, resourceKey: existing.resourceKey };
    const folderId = await ensureFolder(access, client.name, f, { parentId: rootId, id: client.id });
    await tx.clientDriveFolder.create({ data: { clientId, folderId, name: client.name, resourceKey: null } });
    return { id: folderId, resourceKey: null };
  }, { timeout: 30_000 });
}

/** Pasta do processo, dentro da pasta do cliente do processo (o nosso cliente na parte), ou na pasta geral se não houver cliente. */
async function caseFolder(g: Integration, access: string, caseId: string, fallbackClientId: string | null, f: FetchFn): Promise<Parent | null> {
  const organizationId = g.organizationId;
  const c = await db.case.findFirst({
    where: { id: caseId, organizationId },
    select: { id: true, number: true, title: true, driveFolder: { select: { folderId: true, parentId: true } }, parties: { where: { clientId: { not: null } }, select: { clientId: true, isOurClient: true }, orderBy: { createdAt: "asc" } } },
  });
  if (!c) return null;
  const clientId = c.parties.find((p) => p.isOurClient)?.clientId ?? c.parties[0]?.clientId ?? fallbackClientId;
  const parent = clientId ? await clientFolder(g, access, clientId, f) : null;
  const parentId = parent?.id ?? (await rootFolder(g, access, f));
  if (c.driveFolder?.parentId === parentId) return { id: c.driveFolder.folderId, resourceKey: null };
  const name = c.number ? `${c.number} - ${c.title}` : c.title;
  return db.$transaction(async (tx) => {
    await tx.$executeRaw(lockKey("drive-case", organizationId, c.id));
    const existing = await tx.caseDriveFolder.findUnique({ where: { caseId }, select: { folderId: true, parentId: true } });
    if (existing?.parentId === parentId) return { id: existing.folderId, resourceKey: null };
    const folderId = await ensureFolder(access, name, f, { parentId, id: c.id, key: "legalosCaseId", parentResourceKey: parent?.resourceKey ?? null });
    await tx.caseDriveFolder.upsert({ where: { caseId }, create: { caseId, folderId, name, parentId }, update: { folderId, name, parentId } });
    return { id: folderId, resourceKey: null };
  }, { timeout: 30_000 });
}

async function parentFor(g: Integration, access: string, doc: { caseId: string | null; clientId: string | null }, f: FetchFn): Promise<Parent> {
  if (doc.caseId) {
    const p = await caseFolder(g, access, doc.caseId, doc.clientId, f);
    if (p) return p;
  }
  if (doc.clientId) {
    const p = await clientFolder(g, access, doc.clientId, f);
    if (p) return p;
  }
  return { id: await rootFolder(g, access, f), resourceKey: null };
}

/** Manda a versão atual. `replaceFileId`: troca o conteúdo do arquivo que já está lá (mesmo link); se sumiu do Drive, cria outro. */
async function pushToDrive(g: Integration, access: string, doc: { id: string; caseId: string | null; clientId: string | null; currentVersion: number }, opts: { convert: boolean; replaceFileId: string | null }, f: FetchFn) {
  const version = await db.documentVersion.findFirst({ where: { documentId: doc.id, organizationId: g.organizationId, version: doc.currentVersion } });
  if (!version) throw new NotFoundError("Versão não encontrada.");
  const buffer = await readStored(version.storageKey);
  if (opts.replaceFileId) {
    try {
      const r = await updateFileContent(access, { fileId: opts.replaceFileId, mimeType: version.mimeType, buffer }, f);
      return { ...r, isGoogleDoc: false, version: version.version };
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 404)) throw e;
    }
  }
  const parent = await parentFor(g, access, doc, f);
  const sent = await uploadFile(access, { name: version.fileName, mimeType: version.mimeType, parentId: parent.id, parentResourceKey: parent.resourceKey, buffer, convertToDoc: opts.convert }, f);
  return { ...sent, version: version.version };
}

/** Envia a versão atual ao Drive do escritório (pasta do processo ou do cliente). `asGoogleDoc` converte .docx/.odt/.txt/.html em Documento Google editável. Cada envio manual cria um arquivo novo; o link guardado é o do mais recente. */
export async function sendDocumentToDrive(ctx: TenantContext, documentId: string, opts: { asGoogleDoc?: boolean } = {}, f: FetchFn = fetch) {
  const doc = await assertSendable(ctx, documentId);
  const { g, access } = await accessFor(ctx, f);
  const convert = !!opts.asGoogleDoc;
  if (convert && !isConvertible(doc.mimeType)) throw new ValidationError("Este tipo de arquivo não pode virar Documento Google (use .docx, .odt, .txt ou .html).");
  let sent;
  try {
    sent = await pushToDrive(g, access, doc, { convert, replaceFileId: null }, f);
  } catch (e) {
    return wrap(e);
  }
  await db.$transaction(async (tx) => {
    await tx.documentDriveLink.upsert({
      where: { documentId: doc.id },
      create: { documentId: doc.id, organizationId: ctx.organizationId, driveFileId: sent.id, webViewLink: sent.webViewLink, isGoogleDoc: sent.isGoogleDoc, sentVersion: sent.version, sentById: ctx.userId },
      update: { driveFileId: sent.id, webViewLink: sent.webViewLink, isGoogleDoc: sent.isGoogleDoc, sentVersion: sent.version, sentAt: new Date(), sentById: ctx.userId, pulledAt: null },
    });
    await tx.documentDriveSync.deleteMany({ where: { documentId: doc.id } });
    await audit({ action: "document.drive_send", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document", resourceId: doc.id, metadata: { version: sent.version, googleDoc: sent.isGoogleDoc }, meta: ctx.meta }, tx);
  });
  return { link: sent.webViewLink, isGoogleDoc: sent.isGoogleDoc };
}

// ---------------- pasta de todo cliente ativo ----------------

export type DriveFolderBackfillResult = { folders: number; folderFailures: number };

/**
 * Cria a pasta dos clientes ATIVOS que ainda não têm (mesmo sem documento). Só em escritório com o Drive ligado. Idempotente:
 * a pasta é procurada no Drive pela marca do cliente antes de criar. Só leva o nome do cliente — nada de processo.
 * A ordem intercala os escritórios e sorteia dentro de cada um, para que falhas repetidas não travem a fila.
 */
export async function ensureClientDriveFolders(opts: { limit?: number; organizationId?: string; clientIds?: string[] } = {}, f: FetchFn = fetch): Promise<DriveFolderBackfillResult> {
  const out: DriveFolderBackfillResult = { folders: 0, folderFailures: 0 };
  const limit = Math.min(100, Math.max(1, opts.limit ?? 15));
  const only = opts.clientIds?.length ? Prisma.sql`AND c.id = ANY(${opts.clientIds}::uuid[])` : Prisma.empty;
  const org = opts.organizationId ? Prisma.sql`AND c.organization_id = ${opts.organizationId}::uuid` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string; organizationId: string }[]>`
    SELECT id, "organizationId" FROM (
      SELECT c.id, c.organization_id AS "organizationId", row_number() OVER (PARTITION BY c.organization_id ORDER BY random()) AS turn
      FROM clients c
      JOIN google_integrations g ON g.organization_id = c.organization_id AND g.enabled AND g.refresh_token_enc IS NOT NULL
      JOIN organizations o ON o.id = c.organization_id AND o.deleted_at IS NULL AND o.suspended_at IS NULL
      LEFT JOIN client_drive_folders d ON d.client_id = c.id
      WHERE c.deleted_at IS NULL AND c.status = 'ACTIVE' AND d.client_id IS NULL
      ${only}
      ${org}
    ) q
    ORDER BY turn
    LIMIT ${limit}`;

  const tokens = new Map<string, { g: Integration; access: string } | null>(); // null = escritório sem acesso nesta rodada
  for (const row of rows) {
    try {
      if (!tokens.has(row.organizationId)) {
        tokens.set(row.organizationId, null);
        tokens.set(row.organizationId, await accessForOrg(row.organizationId, f));
      }
      const t = tokens.get(row.organizationId);
      if (!t) continue;
      if (!(await clientFolder(t.g, t.access, row.id, f))) continue;
      await audit({ action: "google.client_folder_create", organizationId: row.organizationId, userId: null, resourceType: "client", resourceId: row.id, metadata: { automatic: true } });
      out.folders++;
    } catch (e) {
      out.folderFailures++;
      logger.warn("drive.client_folder_failed", { clientId: row.id, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
    }
  }
  return out;
}

/** Rotina agendada `drive`: documentos pendentes e, em lotes, as pastas dos clientes. Pasta que falha não derruba o envio. */
export async function runDriveRoutine(opts: { limit?: number } = {}, f: FetchFn = fetch) {
  const sync = await runDriveAutoSync(opts, f);
  const folders = await ensureClientDriveFolders({}, f).catch((e): DriveFolderBackfillResult => {
    logger.warn("drive.client_folders_failed", { error: e instanceof Error ? e.message : String(e) });
    return { folders: 0, folderFailures: 1 };
  });
  return { ...sync, ...folders };
}

// ---------------- envio automático ----------------

const AUTO_MAX_ATTEMPTS = 8;
const AUTO_BACKOFF_MIN = [1, 5, 15, 60, 240, 720, 1440];
const AUTO_LEASE_MIN = 10;

export type DriveAutoSyncResult = { claimed: number; sent: number; updated: number; retrying: number; failed: number };

/**
 * Envia sozinho ao Drive o que ainda não está lá: documento novo (a partir de `autoSyncFrom`) e nova versão de um documento já
 * enviado (troca o conteúdo do mesmo arquivo; Documento Google não é sobrescrito, para não perder o que foi editado lá).
 * Sigilosos nunca vão. Cada documento é "reservado" antes do envio, então a rotina agendada e o envio logo após o upload não
 * mandam o mesmo arquivo duas vezes. Falha → nova tentativa com espera crescente; depois de 8, para e aparece em Integrações.
 */
export async function runDriveAutoSync(opts: { limit?: number; documentIds?: string[]; organizationId?: string } = {}, f: FetchFn = fetch): Promise<DriveAutoSyncResult> {
  const out: DriveAutoSyncResult = { claimed: 0, sent: 0, updated: 0, retrying: 0, failed: 0 };
  const limit = Math.min(100, Math.max(1, opts.limit ?? 25));
  const only = opts.documentIds?.length ? Prisma.sql`AND d.id = ANY(${opts.documentIds}::uuid[])` : Prisma.empty;
  const org = opts.organizationId ? Prisma.sql`AND d.organization_id = ${opts.organizationId}::uuid` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string; organizationId: string }[]>`
    SELECT d.id, d.organization_id AS "organizationId"
    FROM documents d
    JOIN google_integrations g ON g.organization_id = d.organization_id AND g.enabled AND g.auto_sync AND g.refresh_token_enc IS NOT NULL
    LEFT JOIN cases c ON c.id = d.case_id
    LEFT JOIN document_drive_links l ON l.document_id = d.id
    LEFT JOIN document_drive_syncs s ON s.document_id = d.id
    WHERE d.deleted_at IS NULL
      AND (d.case_id IS NOT NULL OR d.client_id IS NOT NULL)
      AND (c.id IS NULL OR c.confidential = false)
      AND ((l.document_id IS NULL AND (g.auto_sync_from IS NULL OR d.created_at >= g.auto_sync_from))
        OR (l.document_id IS NOT NULL AND l.is_google_doc = false AND l.sent_version < d.current_version))
      AND (s.document_id IS NULL OR (s.status = 'PENDING' AND s.next_attempt_at <= now()))
      ${only}
      ${org}
    ORDER BY d.created_at
    LIMIT ${limit}`;

  const tokens = new Map<string, Promise<{ g: Integration; access: string }>>();
  for (const row of rows) {
    const claimed = await db.$queryRaw<{ attempts: number }[]>`
      INSERT INTO document_drive_syncs (document_id, organization_id, status, attempts, next_attempt_at, updated_at)
      VALUES (${row.id}::uuid, ${row.organizationId}::uuid, 'PENDING', 0, now() + make_interval(mins => ${AUTO_LEASE_MIN}), now())
      ON CONFLICT (document_id) DO UPDATE SET next_attempt_at = now() + make_interval(mins => ${AUTO_LEASE_MIN}), updated_at = now()
        WHERE document_drive_syncs.status = 'PENDING' AND document_drive_syncs.next_attempt_at <= now()
      RETURNING attempts`;
    if (!claimed[0]) continue; // outro processo pegou este documento
    out.claimed++;
    const attempts = claimed[0].attempts + 1;
    try {
      if (!tokens.has(row.organizationId)) tokens.set(row.organizationId, accessForOrg(row.organizationId, f));
      const { g, access } = await tokens.get(row.organizationId)!;
      const doc = await db.document.findFirst({ where: { id: row.id, organizationId: row.organizationId, deletedAt: null }, select: { id: true, caseId: true, clientId: true, currentVersion: true, driveLink: true } });
      if (!doc) {
        await db.documentDriveSync.deleteMany({ where: { documentId: row.id } });
        continue;
      }
      const link = doc.driveLink;
      if (link && (link.isGoogleDoc || link.sentVersion >= doc.currentVersion)) {
        await db.documentDriveSync.deleteMany({ where: { documentId: doc.id } }); // já está em dia (envio manual no meio do caminho)
        continue;
      }
      const sent = await pushToDrive(g, access, doc, { convert: false, replaceFileId: link?.driveFileId ?? null }, f);
      await db.$transaction(async (tx) => {
        await tx.documentDriveLink.upsert({
          where: { documentId: doc.id },
          create: { documentId: doc.id, organizationId: row.organizationId, driveFileId: sent.id, webViewLink: sent.webViewLink, isGoogleDoc: sent.isGoogleDoc, sentVersion: sent.version, sentById: null },
          update: { driveFileId: sent.id, webViewLink: sent.webViewLink, isGoogleDoc: sent.isGoogleDoc, sentVersion: sent.version, sentAt: new Date(), sentById: null },
        });
        await tx.documentDriveSync.deleteMany({ where: { documentId: doc.id } });
        await audit({ action: "document.drive_auto_send", organizationId: row.organizationId, userId: null, resourceType: "document", resourceId: doc.id, metadata: { version: sent.version, replaced: !!link && link.driveFileId === sent.id } }, tx);
      });
      if (link && link.driveFileId === sent.id) out.updated++;
      else out.sent++;
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      logger.warn("drive.auto_sync_failed", { documentId: row.id, attempts, error: msg });
      const failed = attempts >= AUTO_MAX_ATTEMPTS;
      const wait = AUTO_BACKOFF_MIN[Math.min(attempts - 1, AUTO_BACKOFF_MIN.length - 1)] ?? 1440;
      await db.documentDriveSync.update({ where: { documentId: row.id }, data: { attempts, lastError: msg, status: failed ? "FAILED" : "PENDING", nextAttemptAt: new Date(Date.now() + wait * 60_000) } }).catch(() => undefined);
      if (failed) out.failed++;
      else out.retrying++;
    }
  }
  return out;
}

/** Situação do envio automático, para a tela de Integrações. */
export async function getDriveAutoSyncStatus(ctx: TenantContext) {
  assertCan(ctx, "integrations:manage");
  const g = await load(ctx.organizationId);
  const notSentOld = g?.autoSyncFrom
    ? await db.document.count({ where: { organizationId: ctx.organizationId, deletedAt: null, driveLink: null, createdAt: { lt: g.autoSyncFrom }, OR: [{ caseId: null, clientId: { not: null } }, { case: { confidential: false } }] } })
    : 0;
  const [pending, failed, lastFailure] = await Promise.all([
    db.documentDriveSync.count({ where: { organizationId: ctx.organizationId, status: "PENDING" } }),
    db.documentDriveSync.count({ where: { organizationId: ctx.organizationId, status: "FAILED" } }),
    db.documentDriveSync.findFirst({ where: { organizationId: ctx.organizationId, lastError: { not: null } }, orderBy: { updatedAt: "desc" }, select: { lastError: true } }),
  ]);
  return { autoSync: g?.autoSync ?? true, includesOld: !!g && g.autoSyncFrom === null, notSentOld, pending, failed, lastError: lastFailure?.lastError ?? null };
}

export async function setDriveAutoSync(ctx: TenantContext, enabled: boolean) {
  assertCan(ctx, "integrations:manage");
  const r = await db.googleIntegration.updateMany({ where: { organizationId: ctx.organizationId }, data: { autoSync: enabled } });
  if (r.count === 0) throw new ConflictError("Conecte o Google Drive primeiro.");
  await audit({ action: enabled ? "google.auto_sync_on" : "google.auto_sync_off", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Inclui no envio automático os documentos que já estavam guardados antes de ligar (vão aos poucos, pela rotina agendada). */
export async function includeOldDocumentsInDrive(ctx: TenantContext) {
  assertCan(ctx, "integrations:manage");
  const r = await db.googleIntegration.updateMany({ where: { organizationId: ctx.organizationId }, data: { autoSyncFrom: null } });
  if (r.count === 0) throw new ConflictError("Conecte o Google Drive primeiro.");
  await audit({ action: "google.auto_sync_backfill", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, meta: ctx.meta });
}

/** Volta para a fila os documentos em que o envio automático desistiu. */
export async function retryDriveFailures(ctx: TenantContext) {
  assertCan(ctx, "integrations:manage");
  const r = await db.documentDriveSync.updateMany({ where: { organizationId: ctx.organizationId, status: "FAILED" }, data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  await audit({ action: "google.auto_sync_retry", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "google_integration", resourceId: ctx.organizationId, metadata: { count: r.count }, meta: ctx.meta });
  return r.count;
}

/** Traz de volta o que foi editado no Drive como NOVA versão do documento (a anterior é preservada). Petições em revisão voltam a rascunho (regra de novas versões). */
export async function pullDocumentFromDrive(ctx: TenantContext, documentId: string, f: FetchFn = fetch) {
  const doc = await assertSendable(ctx, documentId);
  const link = await db.documentDriveLink.findFirst({ where: { documentId: doc.id, organizationId: ctx.organizationId } });
  if (!link) throw new ConflictError("Este documento ainda não foi enviado ao Drive.");
  const { access } = await accessFor(ctx, f);
  let buffer: Buffer;
  try {
    buffer = await downloadFile(access, link.driveFileId, link.isGoogleDoc, f);
  } catch (e) {
    return wrap(e);
  }
  const base = doc.name.replace(/\.[^.]+$/, "");
  const name = link.isGoogleDoc ? `${base}.docx` : doc.name;
  const r = await addDocumentVersion(ctx, doc.id, { name, buffer }, "Trazido do Google Drive");
  // A nova versão É o que está no Drive: marca como já enviada, para o envio automático não mandar de volta.
  await db.documentDriveLink.update({ where: { documentId: doc.id }, data: { pulledAt: new Date(), sentVersion: r.version } });
  await audit({ action: "document.drive_pull", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document", resourceId: doc.id, metadata: { version: r.version }, meta: ctx.meta });
  return r;
}

/** Esquece a ligação (o arquivo no Drive não é apagado). */
export async function unlinkDocumentDrive(ctx: TenantContext, documentId: string) {
  const doc = await assertSendable(ctx, documentId).catch(async (e) => {
    if (e instanceof ConflictError) return loadDocumentChecked(ctx, documentId); // sigiloso: permitir desfazer ligação antiga
    throw e;
  });
  const r = await db.documentDriveLink.deleteMany({ where: { documentId: doc.id, organizationId: ctx.organizationId } });
  if (r.count === 0) throw new NotFoundError("Não há ligação com o Drive.");
  await audit({ action: "document.drive_unlink", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document", resourceId: doc.id, meta: ctx.meta });
}
