import { db } from "@/lib/db/client";
import { addDays, todayYmd, weekday } from "@/lib/dates/ymd";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { getObjectStream } from "@/lib/storage/local-storage";
import { normalizeWaId, waIdVariants } from "@/lib/whatsapp/phone";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible } from "./case.service";
import { chatContactBlocked } from "./chat-contact-control.service";
import { clientMessageTarget, sendToClient } from "./chat-send.service";
import { conversationVisibility } from "./chat-visibility";
import { classifyFile, storeNewDocument } from "./document.service";
import { refusal } from "./pending-charge.service";
import { systemSendTemplate, systemSendText, windowAllowsText } from "./whatsapp.service";

/**
 * Documentos que se cobram sozinhos. O pedido é uma lista de pendências do cliente (as mesmas do portal); a equipe guarda
 * na pasta a foto que chegou pelo WhatsApp e o lembrete cobra só o que falta. Sem IA: quem confere o documento é uma pessoa.
 * Nada sai sozinho até alguém ligar DUAS chaves: a do escritório (whatsapp:manage) e a do pedido.
 */

export const MAX_ITEMS = 30;
/** Lembrete automático nunca sai a partir das 19 h nem em fim de semana. */
export const SEND_END_HOUR = 19;
/** Arquivo recém-chegado e ainda não conferido segura o lembrete (para não cobrar o que o cliente acabou de mandar). */
const HOLD_UNFILED_MS = 48 * 3600_000;
const MAX_FAILURES = 3;
const ILLEGIBLE = "a foto anterior ficou ilegível";

const clean = (s: unknown, max: number) => String(s ?? "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

// ---------------- configuração do escritório ----------------

export const REMINDER_DEFAULTS = { enabled: false, intervalDays: 3, maxReminders: 3, sendHour: 9, templateId: null as string | null };

export async function getReminderSettings(ctx: TenantContext) {
  assertCan(ctx, "whatsapp:manage");
  const s = await db.documentReminderSettings.findUnique({ where: { organizationId: ctx.organizationId } });
  return s ? { enabled: s.enabled, intervalDays: s.intervalDays, maxReminders: s.maxReminders, sendHour: s.sendHour, templateId: s.templateId } : { ...REMINDER_DEFAULTS };
}

/** `enabled` nunca muda aqui: ligar é uma decisão à parte (setRemindersEnabled). */
export async function saveReminderSettings(ctx: TenantContext, input: { intervalDays: number; maxReminders: number; sendHour: number; templateId?: string | null }) {
  assertCan(ctx, "whatsapp:manage");
  const int = (v: number, min: number, max: number, label: string) => {
    if (!Number.isInteger(v) || v < min || v > max) throw new ValidationError(`${label}: use um número de ${min} a ${max}.`);
    return v;
  };
  const data = {
    intervalDays: int(input.intervalDays, 1, 30, "Intervalo em dias"),
    maxReminders: int(input.maxReminders, 1, 10, "Máximo de lembretes"),
    sendHour: int(input.sendHour, 8, 18, "Horário"),
    templateId: input.templateId || null,
    updatedById: ctx.userId,
  };
  if (data.templateId) {
    const t = await db.whatsappTemplate.findFirst({ where: { id: data.templateId, organizationId: ctx.organizationId, status: "APPROVED" }, select: { variableCount: true } });
    if (!t) throw new ValidationError("Modelo não encontrado ou não aprovado.");
    if (t.variableCount > 3) throw new ValidationError("O modelo pode ter até 3 variáveis: nome, documentos que faltam e escritório.");
  }
  await db.documentReminderSettings.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data }, update: data });
  await audit({ action: "documents.reminder_settings", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document_reminder", resourceId: ctx.organizationId, meta: ctx.meta });
}

export async function setRemindersEnabled(ctx: TenantContext, enabled: boolean) {
  assertCan(ctx, "whatsapp:manage");
  await db.documentReminderSettings.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, enabled, updatedById: ctx.userId }, update: { enabled, updatedById: ctx.userId } });
  await audit({ action: enabled ? "documents.reminder_enable" : "documents.reminder_disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document_reminder", resourceId: ctx.organizationId, meta: ctx.meta });
}

// ---------------- pedidos ----------------

/** Pedido do próprio escritório e de processo que a pessoa pode ver; o resto responde "não encontrado". */
async function loadRequest(ctx: TenantContext, requestId: string) {
  const r = await db.documentRequest.findFirst({ where: { id: requestId, organizationId: ctx.organizationId }, include: { items: true } });
  if (!r) throw new NotFoundError("Pedido de documentos não encontrado.");
  if (r.caseId) await assertCaseVisible(ctx, r.caseId);
  return r;
}

async function loadItem(ctx: TenantContext, pendingId: string) {
  const item = await db.documentRequestItem.findFirst({ where: { pendingId, organizationId: ctx.organizationId }, select: { requestId: true } });
  if (!item) throw new NotFoundError("Documento pedido não encontrado.");
  const request = await loadRequest(ctx, item.requestId);
  const pending = await db.clientPending.findFirst({ where: { id: pendingId, organizationId: ctx.organizationId } });
  if (!pending) throw new NotFoundError("Documento pedido não encontrado.");
  return { request, pending };
}

export async function createRequest(ctx: TenantContext, input: { clientId: string; caseId?: string | null; title: string; items: string[] }) {
  assertCan(ctx, "clients:write");
  const title = clean(input.title, 120);
  if (!title) throw new ValidationError("Dê um nome à lista (ex.: Reclamação trabalhista).", { title: ["Informe o nome da lista."] });
  const items = [...new Set(input.items.map((x) => clean(x, 160)).filter(Boolean))];
  if (!items.length || items.length > MAX_ITEMS) throw new ValidationError(`Informe de 1 a ${MAX_ITEMS} documentos, um por linha.`, { items: [`De 1 a ${MAX_ITEMS} documentos.`] });
  const client = await db.client.findFirst({ where: { id: input.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  if (input.caseId) await assertCaseVisible(ctx, input.caseId);
  const row = await db.$transaction(async (tx) => {
    const r = await tx.documentRequest.create({ data: { organizationId: ctx.organizationId, clientId: client.id, caseId: input.caseId || null, title, createdById: ctx.userId }, select: { id: true } });
    for (const [position, name] of items.entries()) {
      const p = await tx.clientPending.create({ data: { organizationId: ctx.organizationId, clientId: client.id, caseId: input.caseId || null, title: name, createdById: ctx.userId }, select: { id: true } });
      await tx.documentRequestItem.create({ data: { pendingId: p.id, organizationId: ctx.organizationId, requestId: r.id, position } });
    }
    return r;
  });
  await audit({ action: "documents.request_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document_request", resourceId: row.id, meta: ctx.meta });
  return row;
}

export function reminderText(i: { clientName: string; orgName: string; items: { title: string; note: string | null }[] }) {
  const list = i.items.map((x) => `• ${x.title}${x.note ? ` (${x.note})` : ""}`).join("\n");
  return `Olá, ${firstName(i.clientName)}! Aqui é da equipe do ${i.orgName}. Ainda ${i.items.length === 1 ? "falta este documento" : "faltam estes documentos"}:\n${list}\n\nPode mandar a foto aqui mesmo, bem nítida e com o documento inteiro.`;
}

const STOP_FOOTER = "\n\nPara não receber mais estes lembretes, responda PARAR.";

/** Pedidos do cliente, com o que falta e (para quem vê o WhatsApp) os arquivos recebidos ainda não guardados. */
export async function listRequests(ctx: TenantContext, clientId: string, orgName: string, opts: { conversationId?: string } = {}) {
  assertCan(ctx, "clients:read");
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, phone: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const all = await db.documentRequest.findMany({ where: { organizationId: ctx.organizationId, clientId }, include: { items: { orderBy: { position: "asc" } }, files: { select: { pendingId: true, documentId: true } } }, orderBy: { createdAt: "desc" }, take: 30 });
  const visible: typeof all = [];
  for (const r of all) {
    if (r.caseId && (await assertCaseVisible(ctx, r.caseId).then(() => false, (e) => { if (e instanceof NotFoundError) return true; throw e; }))) continue;
    visible.push(r);
  }
  const pendings = new Map((await db.clientPending.findMany({ where: { organizationId: ctx.organizationId, id: { in: visible.flatMap((r) => r.items.map((i) => i.pendingId)) } }, select: { id: true, title: true, status: true, clientNote: true } })).map((p) => [p.id, p]));
  const settings = await db.documentReminderSettings.findUnique({ where: { organizationId: ctx.organizationId }, select: { enabled: true, maxReminders: true } });
  const target = visible.length ? await clientMessageTarget(ctx, clientId, orgName) : null;
  const blocked = target ? (target.blockedReason ?? (await refusal(ctx.organizationId, client.phone))) : null;
  const requests = visible.map((r) => {
    const items = r.items.flatMap((i) => {
      const p = pendings.get(i.pendingId);
      return p && p.status !== "CANCELED" ? [{ pendingId: p.id, title: p.title, status: p.status, note: i.note, clientNote: p.clientNote, files: r.files.filter((f) => f.pendingId === p.id && f.documentId).length }] : [];
    });
    const missing = items.filter((i) => i.status === "OPEN");
    return {
      id: r.id, title: r.title, createdAt: r.createdAt, remindEnabled: r.remindEnabled, remindersSent: r.remindersSent, lastReminderAt: r.lastReminderAt, lastSkipReason: r.lastSkipReason, items,
      missing: missing.length,
      done: items.every((i) => i.status === "DONE"),
      charge: target && missing.length ? { ...target, blockedReason: blocked, suggested: reminderText({ clientName: target.name, orgName, items: missing }).slice(0, 1000) } : null,
    };
  });
  return {
    requests,
    officeEnabled: settings?.enabled ?? false,
    maxReminders: settings?.maxReminders ?? REMINDER_DEFAULTS.maxReminders,
    received: await unfiledMedia(ctx, clientId, visible, opts.conversationId),
  };
}

async function unfiledMedia(ctx: TenantContext, clientId: string, requests: { createdAt: Date }[], conversationId?: string) {
  if (!requests.length || !can(ctx, "whatsapp:read")) return [];
  const since = new Date(Math.min(...requests.map((r) => r.createdAt.getTime())));
  const rows = await db.whatsappMessage.findMany({
    where: { organizationId: ctx.organizationId, direction: "IN", type: { in: ["image", "document"] }, mediaKey: { not: null }, deletedAt: null, createdAt: { gte: since }, ...(conversationId ? { conversationId } : {}), conversation: { AND: [{ clientId }, conversationVisibility(ctx)] } },
    orderBy: { createdAt: "desc" }, take: 40, select: { id: true, type: true, mediaName: true, createdAt: true },
  });
  const filed = new Set((await db.documentRequestFile.findMany({ where: { organizationId: ctx.organizationId, messageId: { in: rows.map((r) => r.id) } }, select: { messageId: true } })).map((f) => f.messageId));
  return rows.filter((r) => !filed.has(r.id)).map((r) => ({ messageId: r.id, name: r.mediaName ?? (r.type === "image" ? "Foto" : "Arquivo"), at: r.createdAt }));
}

export async function setRequestReminder(ctx: TenantContext, requestId: string, enabled: boolean) {
  assertCan(ctx, "clients:write");
  assertCan(ctx, "whatsapp:write");
  const r = await loadRequest(ctx, requestId);
  await db.documentRequest.update({ where: { id: r.id }, data: { remindEnabled: enabled, lastSkipReason: null, ...(enabled ? { remindersSent: 0 } : {}) } });
  await audit({ action: enabled ? "documents.request_remind_on" : "documents.request_remind_off", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document_request", resourceId: r.id, meta: ctx.meta });
}

/** RECEIVED: conferido. WAIVED: não precisa mais. ILLEGIBLE: volta a faltar, e o lembrete diz por quê. */
export async function setItem(ctx: TenantContext, pendingId: string, action: "RECEIVED" | "WAIVED" | "ILLEGIBLE") {
  assertCan(ctx, "clients:write");
  const { pending } = await loadItem(ctx, pendingId);
  if (pending.status === "CANCELED") throw new ConflictError("Este documento foi dispensado. Atualize a página.");
  const status = action === "RECEIVED" ? "DONE" : action === "WAIVED" ? "CANCELED" : "OPEN";
  await db.clientPending.updateMany({ where: { id: pendingId, organizationId: ctx.organizationId }, data: { status, doneAt: status === "DONE" ? new Date() : null } });
  await db.documentRequestItem.update({ where: { pendingId }, data: { note: action === "ILLEGIBLE" ? ILLEGIBLE : null } });
  await audit({ action: "documents.request_item", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client_pending", resourceId: pendingId, metadata: { action }, meta: ctx.meta });
}

async function readAll(key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const r = (await getObjectStream(key)).getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks);
}

const EXT_BY_MIME: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" };

/** Guarda na pasta do cliente o arquivo que chegou na conversa e risca o item (ou não, se ainda faltam páginas). */
export async function fileMessage(ctx: TenantContext, input: { pendingId: string; messageId: string; complete: boolean }) {
  assertCan(ctx, "documents:write");
  assertCan(ctx, "whatsapp:read");
  assertCan(ctx, "clients:write");
  const { request, pending } = await loadItem(ctx, input.pendingId);
  if (pending.status === "CANCELED") throw new ConflictError("Este documento foi dispensado. Atualize a página.");
  const m = await db.whatsappMessage.findFirst({
    where: { id: input.messageId, organizationId: ctx.organizationId, direction: "IN", mediaKey: { not: null }, deletedAt: null, conversation: { AND: [{ clientId: request.clientId }, conversationVisibility(ctx)] } },
    select: { id: true, mediaKey: true, mediaMime: true, mediaName: true },
  });
  if (!m?.mediaKey) throw new NotFoundError("Arquivo não encontrado na conversa deste cliente.");
  const ext = m.mediaName?.includes(".") ? m.mediaName.split(".").pop()!.toLowerCase() : (EXT_BY_MIME[(m.mediaMime ?? "").split(";")[0]!] ?? "");
  const buffer = await readAll(m.mediaKey);
  const file = { ...classifyFile(`${pending.title.replace(/[\\/]/g, "-")}.${ext}`, buffer), buffer };
  // reserva a mensagem: dois cliques (ou duas pessoas) não guardam a mesma foto duas vezes
  const claim = await db.documentRequestFile.createMany({ data: [{ organizationId: ctx.organizationId, requestId: request.id, pendingId: pending.id, messageId: m.id, createdById: ctx.userId }], skipDuplicates: true });
  if (claim.count !== 1) throw new ConflictError("Este arquivo já foi guardado. Atualize a página.");
  const where = { organizationId_messageId: { organizationId: ctx.organizationId, messageId: m.id } };
  try {
    const doc = await storeNewDocument(ctx, { clientId: request.clientId, caseId: request.caseId }, file, { category: "OUTROS", description: `Recebido pelo WhatsApp. Pedido: ${request.title}`, source: "UPLOAD", templateId: null });
    await db.documentRequestFile.update({ where, data: { documentId: doc.id } });
  } catch (e) {
    await db.documentRequestFile.delete({ where });
    throw e;
  }
  if (input.complete) await db.clientPending.updateMany({ where: { id: pending.id, organizationId: ctx.organizationId }, data: { status: "DONE", doneAt: new Date() } });
  await db.documentRequestItem.update({ where: { pendingId: pending.id }, data: { note: null } });
  await audit({ action: "documents.request_file", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "client_pending", resourceId: pending.id, metadata: { complete: input.complete }, meta: ctx.meta });
}

/** A foto que chegou não dá para ler (ou veio cortada): sai da lista de recebidos, o item volta a faltar e o lembrete explica. */
export async function rejectMessage(ctx: TenantContext, input: { pendingId: string; messageId: string }) {
  assertCan(ctx, "clients:write");
  assertCan(ctx, "whatsapp:read");
  const { request } = await loadItem(ctx, input.pendingId);
  const m = await db.whatsappMessage.findFirst({ where: { id: input.messageId, organizationId: ctx.organizationId, direction: "IN", conversation: { AND: [{ clientId: request.clientId }, conversationVisibility(ctx)] } }, select: { id: true } });
  if (!m) throw new NotFoundError("Arquivo não encontrado na conversa deste cliente.");
  await setItem(ctx, input.pendingId, "ILLEGIBLE");
  await db.documentRequestFile.createMany({ data: [{ organizationId: ctx.organizationId, requestId: request.id, pendingId: input.pendingId, messageId: m.id, createdById: ctx.userId }], skipDuplicates: true });
}

/** "Cobrar agora": uma pessoa lê o texto e clica. Vale o PARAR e a janela de 24 h do envio normal. */
export async function chargeRequest(ctx: TenantContext, requestId: string, text: string) {
  assertCan(ctx, "whatsapp:write");
  assertCan(ctx, "clients:read");
  const r = await loadRequest(ctx, requestId);
  const open = await db.clientPending.count({ where: { organizationId: ctx.organizationId, id: { in: r.items.map((i) => i.pendingId) }, status: "OPEN" } });
  if (!open) throw new ConflictError("Não falta mais nenhum documento. Atualize a página.");
  const client = await db.client.findFirst({ where: { id: r.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { phone: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const why = await refusal(ctx.organizationId, client.phone);
  if (why) throw new ConflictError(why);
  const out = await sendToClient(ctx, { clientId: r.clientId, caseId: r.caseId, text }, "pending");
  if (out.status !== "FAILED") {
    await db.documentReminderSend.create({ data: { organizationId: ctx.organizationId, requestId: r.id, waId: normalizeWaId(client.phone!)!, status: "SENT", conversationId: out.conversationId, createdById: ctx.userId } });
    await db.documentRequest.update({ where: { id: r.id }, data: { lastReminderAt: new Date(), lastSkipReason: null } });
    await audit({ action: "documents.request_charge", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "document_request", resourceId: r.id, meta: ctx.meta });
  }
  return out;
}

// ---------------- rotina automática ----------------

type Settings = { organizationId: string; intervalDays: number; maxReminders: number; sendHour: number; templateId: string | null };

const hourIn = (tz: string, now: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(now)) % 24;

/** Chamada de hora em hora. Cada telefone recebe no máximo um lembrete de documentos por dia. */
export async function runDocumentReminders(now = new Date()): Promise<{ orgs: number; sent: number; skipped: number; failed: number }> {
  const res = { orgs: 0, sent: 0, skipped: 0, failed: 0 };
  for (const s of await db.documentReminderSettings.findMany({ where: { enabled: true } })) {
    try {
      const org = await db.organization.findUnique({ where: { id: s.organizationId }, select: { timezone: true, name: true } });
      if (!org) continue;
      const today = todayYmd(org.timezone, now);
      const hour = hourIn(org.timezone, now);
      if (hour < s.sendHour || hour >= SEND_END_HOUR || weekday(today) === 0 || weekday(today) === 6) continue;
      res.orgs++;
      const requests = await db.documentRequest.findMany({ where: { organizationId: s.organizationId, remindEnabled: true, remindersSent: { lt: s.maxReminders } }, include: { items: { orderBy: { position: "asc" } } }, orderBy: [{ lastReminderAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }], take: 1000 });
      for (const r of requests) {
        const last = todayYmd(org.timezone, r.lastReminderAt ?? r.createdAt);
        if (today < addDays(last, s.intervalDays)) continue;
        const out = await remindOne(s, org.name, r, today, now);
        if (out) res[out]++;
      }
    } catch (err) {
      logger.error("documents.reminder_org_failed", { organizationId: s.organizationId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return res;
}

type DueRequest = { id: string; clientId: string; remindersSent: number; items: { pendingId: string; note: string | null }[] };

async function remindOne(s: Settings, orgName: string, r: DueRequest, today: string, now: Date): Promise<"sent" | "skipped" | "failed" | null> {
  const organizationId = s.organizationId;
  const skip = async (reason: string) => {
    await db.documentRequest.update({ where: { id: r.id }, data: { lastSkipReason: reason } });
    return "skipped" as const;
  };
  const titles = new Map((await db.clientPending.findMany({ where: { organizationId, id: { in: r.items.map((i) => i.pendingId) }, status: "OPEN" }, select: { id: true, title: true } })).map((p) => [p.id, p.title]));
  const missing = r.items.filter((i) => titles.has(i.pendingId)).map((i) => ({ title: titles.get(i.pendingId)!, note: i.note }));
  if (!missing.length) return null;
  // desligaram no meio da rodada? para na hora
  const [office, still] = await Promise.all([
    db.documentReminderSettings.findFirst({ where: { organizationId, enabled: true }, select: { organizationId: true } }),
    db.documentRequest.findFirst({ where: { id: r.id, remindEnabled: true }, select: { id: true } }),
  ]);
  if (!office || !still) return null;
  const client = await db.client.findFirst({ where: { id: r.clientId, organizationId, deletedAt: null }, select: { id: true, name: true, phone: true } });
  if (!client) return skip("cliente não encontrado");
  const waId = client.phone ? normalizeWaId(client.phone) : null;
  if (!waId) return skip("cliente sem telefone válido no cadastro");
  const variants = waIdVariants(waId);
  if (await db.whatsappBillingOptout.findFirst({ where: { organizationId, waId: { in: variants } }, select: { waId: true } })) return skip("o cliente pediu para não receber lembretes (PARAR)");
  const account = await db.whatsappAccount.findFirst({ where: { organizationId, isPrimary: true }, select: { id: true, enabled: true } });
  if (!account?.enabled) return skip("WhatsApp desligado ou não conectado");
  for (const v of variants) if (await chatContactBlocked(organizationId, account.id, v)) return skip("contato bloqueado no atendimento");
  const conv =
    (await db.whatsappConversation.findFirst({ where: { organizationId, accountId: account.id, waId: { in: variants } }, orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } }, select: { id: true, botPaused: true } })) ??
    (await db.whatsappConversation.create({ data: { organizationId, accountId: account.id, waId, clientId: client.id, status: "CLOSED" }, select: { id: true, botPaused: true } }));
  if (conv.botPaused) return skip("automação desligada nesta conversa (Chatbot: Não)");
  const recent = await db.whatsappMessage.findMany({ where: { organizationId, conversationId: conv.id, direction: "IN", type: { in: ["image", "document"] }, deletedAt: null, createdAt: { gt: new Date(now.getTime() - HOLD_UNFILED_MS) } }, select: { id: true }, take: 50 });
  if (recent.length && (await db.documentRequestFile.count({ where: { organizationId, messageId: { in: recent.map((m) => m.id) } } })) < recent.length) return skip("há arquivo recebido do cliente ainda não conferido");
  if (await db.documentReminderSend.findFirst({ where: { organizationId, waId: { in: variants }, status: "SENT", createdAt: { gt: new Date(now.getTime() - 20 * 3600_000) } }, select: { id: true } })) return null;
  const open = await windowAllowsText(organizationId, conv.id);
  if (!open && !s.templateId) return skip("passaram 24 h desde a última mensagem do cliente e não há modelo aprovado configurado");

  const claim = await db.documentReminderSend.createMany({ data: [{ organizationId, requestId: r.id, waId, day: today, conversationId: conv.id, createdAt: now }], skipDuplicates: true });
  if (claim.count !== 1) return null;
  const where = { organizationId_waId_day: { organizationId, waId, day: today } };
  let error: string | null;
  try {
    const out = open
      ? await systemSendText(organizationId, conv.id, reminderText({ clientName: client.name, orgName, items: missing }) + STOP_FOOTER)
      : await systemSendTemplate(organizationId, conv.id, s.templateId!, [firstName(client.name), missing.map((m) => m.title).join("; "), orgName]);
    error = out.status === "SENT" ? null : (out.error ?? "o WhatsApp recusou o envio");
  } catch (err) {
    logger.warn("documents.reminder_send_failed", { error: err instanceof Error ? err.message : String(err) });
    error = err instanceof ConflictError || err instanceof ValidationError ? err.message : "falha ao enviar (a conexão do WhatsApp pode estar fora do ar)";
  }
  await db.documentReminderSend.update({ where, data: { status: error ? "FAILED" : "SENT", reason: error } });
  if (!error) {
    await db.documentRequest.update({ where: { id: r.id }, data: { remindersSent: r.remindersSent + 1, lastReminderAt: now, lastSkipReason: null } });
    return "sent";
  }
  // três falhas seguidas: desliga o lembrete deste pedido em vez de insistir todo dia
  const last = await db.documentReminderSend.findMany({ where: { requestId: r.id }, orderBy: { createdAt: "desc" }, take: MAX_FAILURES, select: { status: true } });
  const giveUp = last.length === MAX_FAILURES && last.every((x) => x.status === "FAILED");
  await db.documentRequest.update({ where: { id: r.id }, data: { lastSkipReason: giveUp ? `3 falhas seguidas, lembrete desligado: ${error}` : error, ...(giveUp ? { remindEnabled: false } : {}) } });
  return "failed";
}
