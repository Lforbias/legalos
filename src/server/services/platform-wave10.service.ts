/** Admin do SaaS: confirmação antes do perigoso, roteiro inicial, códigos, importações, versões da API, cópia da auditoria, demonstrações e grupos. */
import { randomBytes } from "node:crypto";
import { CHECKLIST_IDS, suspiciousRedemptions, type ChecklistText } from "@/lib/admin/wave10";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { RateLimiter } from "@/lib/security/rate-limit";
import { decryptSecret, encryptSecret, mfaKey } from "@/lib/security/totp";
import { assertWebhookUrl, postWebhook, signPayload, WebhookUrlError } from "@/lib/webhooks/transport";
import { audit } from "./audit.service";
import { verifySecondFactor } from "./mfa.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;
export const CONFIRM_MINUTES = 15;

const setting = async (key: string) => (await db.adminSetting.findUnique({ where: { key } }))?.value ?? null;
async function saveSetting(key: string, value: string | null) {
  if (value === null) await db.adminSetting.deleteMany({ where: { key } });
  else await db.adminSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}
const parseJson = <T>(value: string | null, fallback: T): T => {
  try {
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
};

const confirmTries = new RateLimiter(5, 10 * 60_000);
export async function confirmIdentity(pc: PlatformCtx, code: string, now = new Date()) {
  await assertPlatform(pc);
  if (!confirmTries.check(pc.userId)) throw new ValidationError("Muitas tentativas. Aguarde alguns minutos.");
  if (!(await verifySecondFactor(pc.userId, code))) throw new ValidationError("Código incorreto.");
  await saveSetting(`confirm:${pc.userId}`, now.toISOString());
}
export async function confirmedUntil(pc: PlatformCtx, now = new Date()): Promise<Date | null> {
  const at = await setting(`confirm:${pc.userId}`);
  const until = at ? new Date(new Date(at).getTime() + CONFIRM_MINUTES * 60_000) : null;
  return until && until > now ? until : null;
}
export async function assertRecentConfirm(pc: PlatformCtx) {
  if (!(await confirmedUntil(pc))) throw new ValidationError("Ação sensível: confirme antes o código de dois fatores no quadro “Liberar ações sensíveis” desta tela.");
}

export const checklistText = async (): Promise<ChecklistText> => parseJson<ChecklistText>(await setting("checklist"), {});
export async function saveChecklistText(pc: PlatformCtx, id: string, i: { title: string; detail: string; href: string }) {
  await assertPlatform(pc);
  if (!(CHECKLIST_IDS as readonly string[]).includes(id)) throw new ValidationError("Passo desconhecido.");
  const title = i.title.trim().slice(0, 80), detail = i.detail.trim().slice(0, 200), href = i.href.trim().slice(0, 120);
  // só caminho interno: o roteiro nunca leva para outro site
  if (href && !/^\/[a-z0-9\-/]*$/i.test(href)) throw new ValidationError("O link precisa ser um endereço do próprio sistema, como /clientes/novo.");
  const all = await checklistText();
  const entry = { ...(title ? { title } : {}), ...(detail ? { detail } : {}), ...(href ? { href } : {}) };
  if (Object.keys(entry).length) all[id as keyof ChecklistText] = entry;
  else delete all[id as keyof ChecklistText];
  await saveSetting("checklist", JSON.stringify(all));
  await audit({ action: "platform.checklist_update", userId: pc.userId, resourceType: "setting", metadata: { id }, meta: pc.meta });
}

export type GiftPolicy = { maxUses: number | null; requireEnd: boolean };
export const giftPolicy = async (): Promise<GiftPolicy> => parseJson<GiftPolicy>(await setting("gift:policy"), { maxUses: null, requireEnd: false });
export async function saveGiftPolicy(pc: PlatformCtx, p: GiftPolicy) {
  await assertPlatform(pc);
  if (p.maxUses !== null && (!Number.isInteger(p.maxUses) || p.maxUses < 1 || p.maxUses > 100_000)) throw new ValidationError("O teto vai de 1 a 100.000 usos.");
  await saveSetting("gift:policy", p.maxUses === null && !p.requireEnd ? null : JSON.stringify(p));
  await audit({ action: "platform.gift_policy", userId: pc.userId, resourceType: "setting", metadata: { to: p }, meta: pc.meta });
}
export async function assertGiftPolicy(input: { usageLimit: number; expiresAt?: Date | null }) {
  const p = await giftPolicy();
  if (p.maxUses !== null && input.usageLimit > p.maxUses) throw new ValidationError(`O teto definido é de ${p.maxUses} usos por código.`);
  if (p.requireEnd && !input.expiresAt) throw new ValidationError("Informe a data final: ela é obrigatória.");
}

export async function suspiciousCodes(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.giftCodeRedemption.findMany({ where: { status: "APPLIED" }, orderBy: { appliedAt: "desc" }, take: 2000, select: { giftCode: { select: { label: true } }, user: { select: { email: true } } } });
  return suspiciousRedemptions(rows.map((r) => ({ campaign: r.giftCode.label, email: r.user.email })));
}

/** Só contagens: a linha importada (número do processo) nunca é lida. */
export async function importOverview(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const batches = await db.caseImportBatch.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 30 * DAY) } }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, createdAt: true, organization: { select: { name: true } } } });
  const counts = await db.caseImportItem.groupBy({ by: ["batchId", "createStatus"], where: { batchId: { in: batches.map((b) => b.id) } }, _count: { _all: true } });
  return batches.map((b) => {
    const of = (...s: string[]) => counts.filter((c) => c.batchId === b.id && s.includes(c.createStatus)).reduce((n, c) => n + c._count._all, 0);
    return { id: b.id, office: b.organization.name, at: b.createdAt, created: of("CREATED"), existing: of("EXISTS", "DUPLICATE"), problems: of("INVALID", "FAILED") };
  });
}

export type Sunset = { prefix: string; date: string };
export const listSunsets = async (): Promise<Sunset[]> => parseJson<Sunset[]>(await setting("api:sunset"), []);
export async function setSunset(pc: PlatformCtx, prefix: string, date: string | null) {
  await assertPlatform(pc);
  const p = prefix.trim();
  if (!/^\/api\/v1\/[a-z0-9\-/]+$/.test(p)) throw new ValidationError("Informe um caminho da API, como /api/v1/notices.");
  if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))) throw new ValidationError("Informe a data em que sai do ar.");
  const rest = (await listSunsets()).filter((s) => s.prefix !== p);
  const next = date === null ? rest : [...rest, { prefix: p, date }];
  await saveSetting("api:sunset", next.length ? JSON.stringify(next) : null);
  await audit({ action: "platform.api_sunset", userId: pc.userId, resourceType: "setting", metadata: { prefix: p, to: date }, meta: pc.meta });
}
/** Quem ainda chama o que vai sair (pelas chamadas dos últimos 14 dias). */
export async function sunsetCallers(pc: PlatformCtx) {
  await assertPlatform(pc);
  return Promise.all((await listSunsets()).map(async (s) => {
    const rows = await db.apiCall.groupBy({ by: ["organizationId"], where: { path: { startsWith: s.prefix } }, _count: { _all: true } });
    const orgs = await db.organization.findMany({ where: { id: { in: rows.map((r) => r.organizationId) } }, select: { id: true, name: true } });
    return { ...s, callers: rows.map((r) => ({ office: orgs.find((o) => o.id === r.organizationId)?.name ?? "—", calls: r._count._all })) };
  }));
}

export async function auditStream(pc: PlatformCtx) {
  await assertPlatform(pc);
  const s = await db.auditStream.findUnique({ where: { id: "default" }, select: { url: true, sentAt: true, lastError: true } });
  return s;
}
/** Endereço vazio desliga. O segredo só aparece na criação; começa dos eventos novos. */
export async function saveAuditStream(pc: PlatformCtx, url: string): Promise<{ secret: string | null }> {
  await assertPlatform(pc);
  await assertRecentConfirm(pc);
  const u = url.trim();
  if (!u) {
    await db.auditStream.deleteMany({});
    await audit({ action: "platform.audit_stream_off", userId: pc.userId, resourceType: "setting", meta: pc.meta });
    return { secret: null };
  }
  try {
    assertWebhookUrl(u);
  } catch (e) {
    throw new ValidationError(e instanceof WebhookUrlError ? e.message : "Endereço inválido.");
  }
  const key = mfaKey();
  if (!key) throw new ValidationError("A chave de cifra do sistema não está configurada.");
  const secret = `whsec_${randomBytes(32).toString("base64url")}`;
  const data = { url: u, secretEnc: encryptSecret(secret, key), sentAt: new Date(), sentId: null, lastError: null };
  await db.auditStream.upsert({ where: { id: "default" }, create: { id: "default", ...data }, update: data });
  await audit({ action: "platform.audit_stream_on", userId: pc.userId, resourceType: "setting", metadata: { host: new URL(u).host }, meta: pc.meta });
  return { secret };
}
/** Rotina: envia em ordem o que ainda não foi; só avança quando o destino confirma. Sem detalhes nem IP. */
export async function runAuditStream(post = postWebhook, now = new Date()): Promise<number> {
  const s = await db.auditStream.findUnique({ where: { id: "default" } });
  const key = mfaKey();
  if (!s || !key) return 0;
  const rows = await db.auditLog.findMany({
    // folga de 1 minuto: transação lenta não fica para trás
    where: { createdAt: { lt: new Date(now.getTime() - 60_000) }, OR: [{ createdAt: { gt: s.sentAt } }, ...(s.sentId ? [{ createdAt: s.sentAt, id: { gt: s.sentId } }] : [])] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200,
    select: { id: true, createdAt: true, action: true, result: true, organizationId: true, userId: true },
  });
  if (!rows.length) return 0;
  const body = JSON.stringify({ events: rows });
  const r = await post(s.url, body, { "x-legalos-event": "audit.batch", "x-legalos-signature": signPayload(decryptSecret(s.secretEnc, key), body, Math.floor(now.getTime() / 1000)) });
  const last = rows[rows.length - 1]!;
  await db.auditStream.update({ where: { id: "default" }, data: r.ok ? { sentAt: last.createdAt, sentId: last.id, lastError: null } : { lastError: r.error ?? `HTTP ${r.status}` } });
  return r.ok ? rows.length : 0;
}

export async function listDemoSlots(includeBooked: boolean, now = new Date()) {
  const slots = await db.demoSlot.findMany({ where: { startsAt: { gt: now }, ...(includeBooked ? {} : { prospectId: null }) }, orderBy: { startsAt: "asc" }, take: 40 });
  return slots.map((s) => ({ id: s.id, startsAt: s.startsAt, booked: Boolean(s.prospectId) }));
}
export async function addDemoSlot(local: string) {
  const at = new Date(`${local}:00-03:00`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || Number.isNaN(at.getTime()) || at <= new Date()) throw new ValidationError("Escolha um horário no futuro.");
  await db.demoSlot.createMany({ data: { startsAt: at }, skipDuplicates: true });
}
export async function removeDemoSlot(id: string) {
  await db.demoSlot.deleteMany({ where: { id, prospectId: null } });
}
export async function bookDemo(slotId: string, i: { name: string; office: string; phone: string }) {
  const name = i.name.trim().slice(0, 80), office = i.office.trim().slice(0, 120), phone = i.phone.replace(/\D/g, "").slice(0, 13);
  if (name.length < 2 || office.length < 2 || phone.length < 10) throw new ValidationError("Informe seu nome, o escritório e um telefone com DDD.");
  return db.$transaction(async (tx) => {
    const slot = await tx.demoSlot.findFirst({ where: { id: slotId, prospectId: null, startsAt: { gt: new Date() } } });
    if (!slot) throw new NotFoundError("Este horário acabou de ser ocupado. Escolha outro.");
    const p = await tx.comProspect.create({ data: { name: office, phone, stage: "DEMONSTRACAO", nextActionAt: slot.startsAt, nextActionNote: "Demonstração agendada pelo site" } });
    // a condição prospectId nulo garante que dois pedidos ao mesmo tempo não ficam com o mesmo horário
    const taken = await tx.demoSlot.updateMany({ where: { id: slot.id, prospectId: null }, data: { prospectId: p.id } });
    if (taken.count !== 1) throw new NotFoundError("Este horário acabou de ser ocupado. Escolha outro.");
    await tx.comContact.create({ data: { prospectId: p.id, name, phone } });
    await tx.comActivity.create({ data: { prospectId: p.id, kind: "DEMONSTRACAO", summary: "Demonstração agendada pelo site", nextActionAt: slot.startsAt } });
    return slot.startsAt;
  });
}

/** Mesmo recorte por plano: quantos escritórios, quantos usaram na semana e quantos pagam. */
export async function planGroups(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const orgs = await db.organization.findMany({ where: { deletedAt: null, isTestAccount: false }, select: { id: true, subscription: { select: { status: true, plan: { select: { name: true } } } } } });
  const used = new Set((await db.auditLog.groupBy({ by: ["organizationId"], where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) }, userId: { not: null }, organizationId: { in: orgs.map((o) => o.id) } } })).map((r) => r.organizationId));
  const groups = new Map<string, { offices: number; active: number; paying: number }>();
  for (const o of orgs) {
    const name = o.subscription?.plan.name ?? "Sem plano";
    const g = groups.get(name) ?? { offices: 0, active: 0, paying: 0 };
    g.offices++;
    if (used.has(o.id)) g.active++;
    if (o.subscription?.status === "ACTIVE") g.paying++;
    groups.set(name, g);
  }
  return [...groups].map(([plan, g]) => ({ plan, ...g })).sort((a, b) => b.offices - a.offices);
}
