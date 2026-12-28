import { createHash, randomUUID } from "node:crypto";
import JSZip from "jszip";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { getTranscriber } from "@/lib/ai/gemini";
import { AiProviderError } from "@/lib/ai/provider";
import { buildAnnexPdf, type AnnexMessage } from "@/lib/chat-export/annex-pdf";
import { chatDate, MAX_MESSAGES, mediaKind, parseChatText } from "@/lib/chat-export/parse";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { deleteObject, getObjectStream, putObject } from "@/lib/storage/local-storage";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible, hiddenCaseIds } from "./case.service";
import { assertCredits, chargeCredits } from "./credit.service";
import { ALLOWED_TYPES, sanitizeFileName, uploadDocument } from "./document.service";
import { assertModule } from "./org-security.service";
import { assertStorageAvailable } from "./plan.service";
import { userNames } from "./members";

/**
 * Conversa que o cliente exportou do próprio celular. A equipe envia o ZIP (ou TXT); o original é guardado intacto,
 * as mensagens ficam em ordem para busca e marcação, e os trechos marcados viram um anexo em PDF nos Documentos.
 * Áudio só vai ao Google quando alguém aperta "Transcrever" e com a IA ligada no escritório.
 */
export const MAX_EXPORT_BYTES = 16 * 1024 * 1024; // abaixo do limite de 17 MB do proxy
const MAX_CHAT_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const MAX_ANNEX_MARKED = 300;
const MAX_ANNEX_IMAGE_BYTES = 10 * 1024 * 1024;
export const CONTEXT_MESSAGES = 2;
export const PAGE_MESSAGES = 200;
export const TRANSCRIBE_BATCH = 10;

function assertRead(ctx: TenantContext) {
  assertCan(ctx, "clients:read");
  assertCan(ctx, "documents:read");
}

/** Conversa ligada a processo sigiloso só aparece para quem vê o processo. */
async function visibleWhere(ctx: TenantContext): Promise<Prisma.ChatExportWhereInput> {
  const hidden = await hiddenCaseIds(ctx);
  return { organizationId: ctx.organizationId, ...(hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {}) };
}

async function assertClient(ctx: TenantContext, clientId: string) {
  const c = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true } });
  if (!c) throw new NotFoundError("Cliente não encontrado.");
  return c;
}

async function loadExport(ctx: TenantContext, id: string) {
  assertRead(ctx);
  const row = await db.chatExport.findFirst({ where: { AND: [{ id }, await visibleWhere(ctx)] } });
  if (!row) throw new NotFoundError("Conversa não encontrada.");
  await assertClient(ctx, row.clientId);
  return row;
}

/** Descompacta uma entrada parando no limite (não confia no tamanho declarado no ZIP). */
function readEntry(entry: JSZip.JSZipObject, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const stream = entry.nodeStream("nodebuffer") as NodeJS.ReadableStream & { destroy?: () => void };
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > max) {
        stream.pause();
        stream.removeAllListeners("data");
        reject(new ValidationError("Um arquivo dentro do ZIP é grande demais."));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("error", () => reject(new ValidationError("Não foi possível abrir o ZIP.")));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

async function openZip(buffer: Buffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new ValidationError("Não foi possível abrir o ZIP. Envie o arquivo exatamente como saiu do celular.");
  }
  if (Object.keys(zip.files).length > MAX_ENTRIES) throw new ValidationError("O ZIP tem arquivos demais.");
  return zip;
}

const baseName = (path: string) => path.split("/").pop() ?? path;
const isZip = (b: Buffer) => b[0] === 0x50 && b[1] === 0x4b;

export async function importChatExport(ctx: TenantContext, input: { clientId: string; caseId?: string | null; fileName: string; buffer: Buffer }) {
  assertRead(ctx);
  assertCan(ctx, "documents:write");
  const client = await assertClient(ctx, input.clientId);
  const caseId = input.caseId || null;
  if (caseId) {
    assertCan(ctx, "cases:read");
    await assertCaseVisible(ctx, caseId);
    const party = await db.caseParty.findFirst({ where: { caseId, organizationId: ctx.organizationId, clientId: client.id }, select: { id: true } });
    if (!party) throw new ValidationError("O processo escolhido não é deste cliente.");
  }
  const { buffer } = input;
  if (!buffer.length) throw new ValidationError("O arquivo está vazio.");
  if (buffer.length > MAX_EXPORT_BYTES) throw new ValidationError("O arquivo passa de 16 MB. Exporte um período menor ou \"sem mídia\".");
  const fileName = sanitizeFileName(input.fileName);

  let chatText: string;
  let chatEntry: string | null = null;
  const media = new Map<string, string>(); // nome do arquivo → caminho no ZIP
  if (isZip(buffer)) {
    const zip = await openZip(buffer);
    const files = Object.values(zip.files).filter((f) => !f.dir && !f.name.startsWith("__MACOSX/"));
    for (const f of files) media.set(baseName(f.name), f.name);
    const texts = files.filter((f) => f.name.toLowerCase().endsWith(".txt"));
    const chosen = texts.find((f) => /^(_chat|conversa |whatsapp chat)/i.test(baseName(f.name))) ?? (texts.length === 1 ? texts[0] : undefined);
    if (!chosen) throw new ValidationError("Não encontrei o texto da conversa dentro do ZIP.");
    chatEntry = chosen.name;
    chatText = (await readEntry(chosen, MAX_CHAT_BYTES)).toString("utf8");
  } else {
    if (!fileName.toLowerCase().endsWith(".txt") || buffer.subarray(0, 8192).includes(0)) throw new ValidationError("Envie o ZIP (ou o TXT) gerado por \"Exportar conversa\".");
    if (buffer.length > MAX_CHAT_BYTES) throw new ValidationError("O texto passa de 10 MB.");
    chatText = buffer.toString("utf8");
  }

  const messages = parseChatText(chatText);
  if (!messages.length) throw new ValidationError("Não reconheci mensagens neste arquivo. Use a opção \"Exportar conversa\" do WhatsApp.");
  if (messages.length > MAX_MESSAGES) throw new ValidationError(`A conversa passa de ${MAX_MESSAGES.toLocaleString("pt-BR")} mensagens. Exporte um período menor.`);

  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (await db.chatExport.findFirst({ where: { organizationId: ctx.organizationId, clientId: client.id, sha256 }, select: { id: true } })) {
    throw new ConflictError("Este mesmo arquivo já foi enviado para este cliente.");
  }
  await assertStorageAvailable(ctx.organizationId, buffer.length);
  const storageKey = `${ctx.organizationId}/${randomUUID()}`;
  await putObject(storageKey, buffer);
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.chatExport.create({
        data: { organizationId: ctx.organizationId, clientId: client.id, caseId, fileName, sizeBytes: buffer.length, sha256, storageKey, chatEntry, messageCount: messages.length, uploadedById: ctx.userId },
      });
      for (let i = 0; i < messages.length; i += 1000) {
        await tx.chatExportMessage.createMany({
          data: messages.slice(i, i + 1000).map((m, j) => ({
            organizationId: ctx.organizationId, exportId: row.id, seq: i + j + 1, sentAt: m.sentAt, author: m.author,
            body: m.body.replaceAll("\u0000", "").slice(0, 20_000), mediaName: m.mediaName, mediaEntry: m.mediaName ? (media.get(m.mediaName) ?? null) : null,
          })),
        });
      }
      await audit({ action: "document.chat_export_import", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "chat_export", resourceId: row.id, metadata: { clientId: client.id, caseId, messages: messages.length, sha256 }, meta: ctx.meta }, tx);
      return row;
    }, { timeout: 60_000 });
  } catch (err) {
    await deleteObject(storageKey);
    throw err;
  }
}

export async function listChatExports(ctx: TenantContext, clientId: string) {
  assertRead(ctx);
  await assertClient(ctx, clientId);
  const rows = await db.chatExport.findMany({ where: { AND: [{ clientId }, await visibleWhere(ctx)] }, orderBy: { createdAt: "desc" }, take: 100 });
  const [names, marked] = await Promise.all([
    userNames(ctx, rows.map((r) => r.uploadedById)),
    db.chatExportMessage.groupBy({ by: ["exportId"], where: { organizationId: ctx.organizationId, exportId: { in: rows.map((r) => r.id) }, marked: true }, _count: true }),
  ]);
  const counts = new Map(marked.map((m) => [m.exportId, m._count]));
  return rows.map((r) => ({ ...r, uploadedBy: names.get(r.uploadedById) ?? "ex-membro", marked: counts.get(r.id) ?? 0 }));
}

export async function getChatExport(ctx: TenantContext, id: string, f: { q?: string; onlyMarked?: boolean; page?: number } = {}) {
  const row = await loadExport(ctx, id);
  const q = f.q?.trim().slice(0, 100);
  const where: Prisma.ChatExportMessageWhereInput = {
    organizationId: ctx.organizationId,
    exportId: row.id,
    ...(f.onlyMarked ? { marked: true } : {}),
    ...(q ? { OR: (["body", "author", "mediaName", "transcript"] as const).map((k) => ({ [k]: { contains: q, mode: "insensitive" as const } })) } : {}),
  };
  const [total, marked, pendingAudios] = await Promise.all([
    db.chatExportMessage.count({ where }),
    db.chatExportMessage.count({ where: { organizationId: ctx.organizationId, exportId: row.id, marked: true } }),
    markedAudios(ctx, row.id),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_MESSAGES));
  const page = Math.min(pages, Math.max(1, Math.trunc(f.page || 1)));
  const messages = await db.chatExportMessage.findMany({ where, orderBy: { seq: "asc" }, skip: (page - 1) * PAGE_MESSAGES, take: PAGE_MESSAGES });
  return { chat: row, messages, total, page, pages, marked, pendingAudios: pendingAudios.length };
}

export async function setMessageMarked(ctx: TenantContext, exportId: string, seq: number, marked: boolean) {
  assertCan(ctx, "documents:write");
  const row = await loadExport(ctx, exportId);
  const r = await db.chatExportMessage.updateMany({ where: { organizationId: ctx.organizationId, exportId: row.id, seq }, data: { marked } });
  if (!r.count) throw new NotFoundError("Mensagem não encontrada.");
}

/** Arquivo de dentro do ZIP (áudio, foto…). Lido do original a cada pedido; nada é regravado. */
export async function chatExportMedia(ctx: TenantContext, exportId: string, seq: number) {
  const row = await loadExport(ctx, exportId);
  const m = await db.chatExportMessage.findFirst({ where: { organizationId: ctx.organizationId, exportId: row.id, seq }, select: { mediaEntry: true, mediaName: true } });
  if (!m?.mediaEntry || !m.mediaName) throw new NotFoundError("Arquivo não encontrado na conversa.");
  const zip = await openZip(await original(row.storageKey));
  const entry = zip.file(m.mediaEntry);
  if (!entry) throw new NotFoundError("Arquivo não encontrado na conversa.");
  const data = await readEntry(entry, MAX_MEDIA_BYTES);
  const kind = mediaKind(m.mediaName);
  const type = ALLOWED_TYPES[m.mediaName.split(".").pop()!.toLowerCase()];
  // só mídia conferida pelo conteúdo abre no navegador; o resto é sempre baixado
  const inline = kind !== "file" && Boolean(type?.sniff(data));
  return { name: m.mediaName, data, mime: inline ? type!.mime : "application/octet-stream", inline };
}

async function original(storageKey: string): Promise<Buffer> {
  return Buffer.from(await new Response(await getObjectStream(storageKey)).arrayBuffer());
}

export async function chatExportOriginal(ctx: TenantContext, exportId: string) {
  const row = await loadExport(ctx, exportId);
  await audit({ action: "document.chat_export_download", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "chat_export", resourceId: row.id, meta: ctx.meta });
  return { name: row.fileName, data: await original(row.storageKey) };
}

export async function deleteChatExport(ctx: TenantContext, id: string) {
  assertCan(ctx, "documents:write");
  const row = await loadExport(ctx, id);
  if (row.uploadedById !== ctx.userId) assertCan(ctx, "organization:manage");
  await db.$transaction(async (tx) => {
    await tx.chatExport.deleteMany({ where: { id: row.id, organizationId: ctx.organizationId } });
    await audit({ action: "document.chat_export_delete", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "chat_export", resourceId: row.id, metadata: { sha256: row.sha256 }, meta: ctx.meta }, tx);
  });
  await deleteObject(row.storageKey);
  return row.clientId;
}

async function markedAudios(ctx: TenantContext, exportId: string) {
  const rows = await db.chatExportMessage.findMany({ where: { organizationId: ctx.organizationId, exportId, marked: true, transcript: null, mediaEntry: { not: null } }, orderBy: { seq: "asc" } });
  return rows.filter((m) => mediaKind(m.mediaName!) === "audio");
}

/** Transcreve os áudios marcados que ainda não têm texto (até 10 por vez). */
export async function transcribeMarked(ctx: TenantContext, exportId: string): Promise<{ done: number; left: number }> {
  assertCan(ctx, "documents:write");
  assertCan(ctx, "ai:use");
  const row = await loadExport(ctx, exportId);
  await assertModule(ctx.organizationId, "ia");
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { aiEnabled: true } });
  if (!org?.aiEnabled) throw new ConflictError("A IA está desligada neste escritório. Peça a quem administra para ligá-la (o áudio é enviado ao Google).");
  const sw = await db.whatsappExtrasSettings.findUnique({ where: { organizationId: ctx.organizationId }, select: { transcribeEnabled: true } });
  if (!sw?.transcribeEnabled) throw new ConflictError("A transcrição de áudio está desligada. Quem administra o WhatsApp liga em Configurações.");
  const t = getTranscriber();
  if (!t) throw new ConflictError("A transcrição não está configurada neste sistema (falta a chave do Gemini).");
  const pending = await markedAudios(ctx, row.id);
  if (!pending.length) return { done: 0, left: 0 };
  const zip = await openZip(await original(row.storageKey));
  let done = 0;
  for (const m of pending.slice(0, TRANSCRIBE_BATCH)) {
    const entry = zip.file(m.mediaEntry!);
    const mime = ALLOWED_TYPES[m.mediaName!.split(".").pop()!.toLowerCase()]?.mime;
    if (!entry || !mime) continue;
    await assertCredits(ctx.organizationId, "audio.transcribe");
    const data = await readEntry(entry, 10 * 1024 * 1024);
    let r;
    try {
      r = await t.transcribe({ mime, data });
    } catch (e) {
      if (e instanceof AiProviderError) throw new ConflictError(e.message);
      throw e;
    }
    await db.chatExportMessage.updateMany({ where: { id: m.id, organizationId: ctx.organizationId }, data: { transcript: r.text } });
    await db.aiUsage.create({ data: { organizationId: ctx.organizationId, userId: ctx.userId, feature: "audio_transcribe", provider: t.name, model: t.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens } });
    await chargeCredits(ctx.organizationId, "audio.transcribe", { type: "chat_export_message", id: m.id, userId: ctx.userId });
    await audit({ action: "ai.transcribe_audio", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "chat_export_message", resourceId: m.id, meta: ctx.meta });
    done++;
  }
  return { done, left: pending.length - done };
}

/** Gera o PDF dos trechos marcados e guarda nos Documentos do processo (ou do cliente). */
export async function generateChatAnnex(ctx: TenantContext, exportId: string) {
  assertCan(ctx, "documents:write");
  const row = await loadExport(ctx, exportId);
  const client = await assertClient(ctx, row.clientId);
  const marked = await db.chatExportMessage.findMany({ where: { organizationId: ctx.organizationId, exportId: row.id, marked: true }, orderBy: { seq: "asc" }, select: { seq: true } });
  if (!marked.length) throw new ValidationError("Marque ao menos uma mensagem antes de gerar o anexo.");
  if (marked.length > MAX_ANNEX_MARKED) throw new ValidationError(`Marque no máximo ${MAX_ANNEX_MARKED} mensagens por anexo.`);

  // cada trecho leva as mensagens ao redor; intervalos que se encostam viram um só
  const ranges: [number, number][] = [];
  for (const { seq } of marked) {
    const from = seq - CONTEXT_MESSAGES, to = seq + CONTEXT_MESSAGES;
    const last = ranges.at(-1);
    if (last && from <= last[1] + 1) last[1] = to;
    else ranges.push([from, to]);
  }
  const rows = await db.chatExportMessage.findMany({ where: { organizationId: ctx.organizationId, exportId: row.id, OR: ranges.map(([a, b]) => ({ seq: { gte: a, lte: b } })) }, orderBy: { seq: "asc" } });
  const zip = row.chatEntry ? await openZip(await original(row.storageKey)) : null;
  let imageBytes = 0;
  const full = new Map<number, AnnexMessage>();
  for (const m of rows) {
    const out: AnnexMessage = { sentAt: m.sentAt, author: m.author, body: m.body, mediaName: m.mediaName, marked: m.marked, transcript: m.transcript };
    const entry = m.marked && m.mediaEntry ? zip?.file(m.mediaEntry) : null;
    if (entry) {
      const data = await readEntry(entry, MAX_MEDIA_BYTES);
      out.mediaSha256 = createHash("sha256").update(data).digest("hex");
      if (/\.(jpe?g|png)$/i.test(m.mediaName!) && imageBytes + data.length <= MAX_ANNEX_IMAGE_BYTES) {
        out.image = data;
        imageBytes += data.length;
      }
    }
    full.set(m.seq, out);
  }
  const blocks = ranges.map(([a, b]) => rows.filter((m) => m.seq >= a && m.seq <= b).map((m) => full.get(m.seq)!));

  const [names, org] = await Promise.all([userNames(ctx, [row.uploadedById]), db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true } })]);
  const when = new Intl.DateTimeFormat("pt-BR", { timeZone: ctx.timezone, dateStyle: "short", timeStyle: "short" });
  const period = await db.chatExportMessage.aggregate({ where: { exportId: row.id, organizationId: ctx.organizationId }, _min: { sentAt: true }, _max: { sentAt: true } });
  const pdf = await buildAnnexPdf({
    title: `Trechos de conversa — ${client.name}`,
    header: [
      org.name,
      `Arquivo de origem: ${row.fileName} (enviado ao escritório por ${names.get(row.uploadedById) ?? "ex-membro"} em ${when.format(row.createdAt)})`,
      `SHA-256 do arquivo de origem: ${row.sha256}`,
      `Conversa de ${chatDate(period._min.sentAt!)} a ${chatDate(period._max.sentAt!)}, com ${row.messageCount} mensagens. Marcadas neste anexo: ${marked.length}.`,
      `Cada trecho traz as ${CONTEXT_MESSAGES} mensagens anteriores e posteriores. Datas, horas e autores são os que constam no arquivo exportado do celular.`,
    ],
    footer: `${row.fileName} · SHA-256 ${row.sha256.slice(0, 16)}`,
    blocks,
  });
  const owner = row.caseId ? { caseId: row.caseId } : { clientId: row.clientId };
  const doc = await uploadDocument(ctx, owner, { name: `Trechos da conversa - ${client.name}.pdf`, buffer: pdf }, { description: `Gerado de ${row.fileName} (SHA-256 ${row.sha256}).` }, { maxBytes: MAX_EXPORT_BYTES });
  await audit({ action: "document.chat_export_annex", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "chat_export", resourceId: row.id, metadata: { documentId: doc.id, marked: marked.length }, meta: ctx.meta });
  return { documentId: doc.id };
}

/** Processos do cliente que a pessoa enxerga (para ligar a conversa a um deles). */
export async function clientCasesForExport(ctx: TenantContext, clientId: string) {
  if (!can(ctx, "cases:read")) return [];
  const hidden = await hiddenCaseIds(ctx);
  return db.case.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, parties: { some: { clientId } }, id: { notIn: hidden } }, select: { id: true, title: true }, orderBy: { createdAt: "desc" }, take: 100 });
}
