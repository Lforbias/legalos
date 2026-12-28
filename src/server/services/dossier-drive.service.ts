/** Grava o dossiê no Drive em LegalOS/Dossiês/CLIENTE/…: só o que mudou, e tira o que não pode mais estar lá. */
import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { DriveError, ensureFolder, trashFile, updateFileContent, uploadFile, type FetchFn } from "@/lib/google/drive";
import { ConflictError } from "@/lib/permissions/check";
import { formatDateTime } from "@/lib/dates/format";
import type { TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertDossierAccess, buildDossier, type DossierFileContent } from "./dossier.service";
import { accessForOrg, rootFolder } from "./google-drive.service";

const INDEX = "índice";
/** O Google pediu para esperar: a carga em lotes para aqui e retoma na próxima rodada. */
export class DriveBusyError extends ConflictError {}
export type DossierResult = { written: number; unchanged: number; removed: number; folderUrl: string };

/** Grava um arquivo se o conteúdo mudou. */
async function put(ctx: TenantContext, access: string, f: FetchFn, owner: string, file: DossierFileContent, parent: () => Promise<string>, old?: { driveFileId: string; hash: string }) {
  const org = ctx.organizationId;
  // a data fica fora da comparação: senão tudo seria regravado sempre
  const hash = createHash("sha256").update(file.content).digest("hex");
  if (old?.hash === hash) return false;
  const json = file.path.endsWith(".json");
  const body = json ? file.content : `Atualizado em ${formatDateTime(new Date(), ctx.timezone)} a partir do LegalOS. Alterações feitas aqui não voltam para o sistema.\n\n${file.content}\n`;
  // JSON vai como texto puro para o leitor do Drive conseguir abrir
  const mimeType = json ? "text/plain" : "text/markdown";
  const buffer = Buffer.from(body, "utf8");
  let id: string | null = null;
  if (old) {
    try {
      id = (await updateFileContent(access, { fileId: old.driveFileId, mimeType, buffer }, f)).id;
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 404)) throw e;
    }
  }
  id ??= (await uploadFile(access, { name: file.path.slice(file.path.lastIndexOf("/") + 1), mimeType, parentId: await parent(), buffer, convertToDoc: false }, f)).id;
  await db.dossierFile.upsert({
    where: { organizationId_clientId_path: { organizationId: org, clientId: owner, path: file.path } },
    create: { organizationId: org, clientId: owner, path: file.path, driveFileId: id, hash },
    update: { driveFileId: id, hash },
  });
  return true;
}

/** Índice de quem tem dossiê, para achar um entre muitos. Fica na pasta "Dossiês". */
async function writeIndex(ctx: TenantContext, access: string, base: string, f: FetchFn) {
  const org = ctx.organizationId;
  const homes = await db.dossierFile.findMany({ where: { organizationId: org, path: "." } });
  const clients = await db.client.findMany({ where: { organizationId: org, id: { in: homes.map((h) => h.clientId) }, deletedAt: null }, select: { id: true, name: true, document: true }, orderBy: { name: "asc" } });
  const folderOf = new Map(homes.map((h) => [h.clientId, h.driveFileId]));
  const index = { path: INDEX, content: ["# Índice dos dossiês", "", ...clients.map((c) => `- ${c.name} · ${c.document ?? "sem CPF/CNPJ"} · https://drive.google.com/drive/folders/${folderOf.get(c.id)}`)].join("\n") };
  const old = await db.dossierFile.findUnique({ where: { organizationId_clientId_path: { organizationId: org, clientId: org, path: INDEX } } });
  await put(ctx, access, f, org, index, async () => base, old ?? undefined);
}

const dossiersFolder = async (ctx: TenantContext, access: string, root: string, f: FetchFn) => ensureFolder(access, "Dossiês", f, { parentId: root, id: `dossies:${ctx.organizationId}` });

/** Cliente excluído: a pasta dele vai para a lixeira do Drive e sai do índice. */
export async function removeDossier(ctx: TenantContext, clientId: string, f: FetchFn = fetch): Promise<void> {
  assertDossierAccess(ctx);
  const org = ctx.organizationId;
  const rows = await db.dossierFile.findMany({ where: { organizationId: org, clientId } });
  if (!rows.length) return;
  const { g, access } = await accessForOrg(org, f);
  try {
    for (const r of rows) await trashFile(access, r.driveFileId, f);
    await db.dossierFile.deleteMany({ where: { organizationId: org, clientId } });
    await writeIndex(ctx, access, await dossiersFolder(ctx, access, await rootFolder(g, access, f), f), f);
  } catch (e) {
    if (e instanceof DriveError) throw e.status === 429 ? new DriveBusyError(e.message) : new ConflictError(e.message);
    throw e;
  }
  await audit({ action: "dossier.drive_remove", organizationId: org, userId: ctx.userId, resourceType: "client", resourceId: clientId, meta: ctx.meta });
}

export async function sendDossierToDrive(ctx: TenantContext, clientId: string, f: FetchFn = fetch): Promise<DossierResult> {
  assertDossierAccess(ctx);
  const org = ctx.organizationId;
  const dossier = await buildDossier(ctx, clientId);
  const { g, access } = await accessForOrg(org, f);
  const stored = new Map((await db.dossierFile.findMany({ where: { organizationId: org, clientId } })).map((r) => [r.path, r]));
  const out: DossierResult = { written: 0, unchanged: 0, removed: 0, folderUrl: "" };
  try {
    // pasta separada das pastas de documentos: uma delas pode ter sido compartilhada com o cliente
    const base = await dossiersFolder(ctx, access, await rootFolder(g, access, f), f);
    const home = await ensureFolder(access, dossier.clientName, f, { parentId: base, id: clientId });
    out.folderUrl = `https://drive.google.com/drive/folders/${home}`;
    const folders = new Map<string, string>([["", home]]);
    const folderFor = async (path: string): Promise<string> => {
      const known = folders.get(path);
      if (known) return known;
      const cut = path.lastIndexOf("/");
      const parent = await folderFor(cut < 0 ? "" : path.slice(0, cut));
      const id = await ensureFolder(access, path.slice(cut + 1), f, { parentId: parent, id: createHash("sha256").update(`${clientId}/${path}`).digest("hex").slice(0, 40) });
      folders.set(path, id);
      return id;
    };

    // o que saiu do dossiê (processo que virou sigiloso, por exemplo) sai do Drive antes de gravar o resto
    const wanted = new Set(dossier.files.map((x) => x.path));
    for (const [path, row] of stored) {
      if (path === "." || wanted.has(path)) continue;
      await trashFile(access, row.driveFileId, f);
      await db.dossierFile.delete({ where: { organizationId_clientId_path: { organizationId: org, clientId, path } } });
      out.removed++;
    }
    for (const file of dossier.files) {
      const cut = file.path.lastIndexOf("/");
      if (await put(ctx, access, f, clientId, file, () => folderFor(cut < 0 ? "" : file.path.slice(0, cut)), stored.get(file.path))) out.written++;
      else out.unchanged++;
    }
    await db.dossierFile.upsert({
      where: { organizationId_clientId_path: { organizationId: org, clientId, path: "." } },
      create: { organizationId: org, clientId, path: ".", driveFileId: home, hash: "" },
      update: { driveFileId: home, updatedAt: new Date() },
    });

    await writeIndex(ctx, access, base, f);
  } catch (e) {
    if (e instanceof DriveError) throw e.status === 429 ? new DriveBusyError(e.message) : new ConflictError(e.message);
    throw e;
  }
  if (out.written || out.removed) await audit({ action: "dossier.drive_send", organizationId: org, userId: ctx.userId, resourceType: "client", resourceId: clientId, metadata: { written: out.written, removed: out.removed }, meta: ctx.meta });
  return out;
}
