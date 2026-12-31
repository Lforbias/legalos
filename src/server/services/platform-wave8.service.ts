/** Admin do SaaS: anotações, OAB, chamadas da API, instalações do agente, renovação de certificado e pautas. */
import { FOLLOW_UP } from "@/lib/admin/sales";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { addActivity, type ComCtx } from "./comercial.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

export async function listNotes(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.adminNote.findMany({ orderBy: { noteOn: "desc" }, take: 30 });
}
export async function addNote(pc: PlatformCtx, on: string, text: string) {
  await assertPlatform(pc);
  const t = text.trim().slice(0, 200);
  if (!isDate(on) || t.length < 3) throw new ValidationError("Informe a data e o que aconteceu.");
  await db.adminNote.create({ data: { noteOn: new Date(on), text: t } });
}
export async function removeNote(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  await db.adminNote.deleteMany({ where: { id } });
}

/** Inscrições informadas no cadastro que ninguém conferiu no Cadastro Nacional. */
export async function oabToCheck(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.welcomeOnboarding.findMany({ select: { userId: true, data: true, user: { select: { name: true } } }, orderBy: { createdAt: "desc" }, take: 500 });
  const done = new Set((await db.oabCheck.findMany({ select: { userId: true } })).map((c) => c.userId));
  return rows.flatMap((r) => {
    const d = (r.data ?? {}) as { oabNumber?: string; oabUf?: string };
    return d.oabNumber && d.oabUf && !done.has(r.userId) ? [{ userId: r.userId, name: r.user.name, oab: `${d.oabNumber}/${d.oabUf}` }] : [];
  }).slice(0, 30);
}
export async function markOabChecked(pc: PlatformCtx, userId: string) {
  await assertPlatform(pc);
  await db.oabCheck.upsert({ where: { userId }, create: { userId }, update: { checkedAt: new Date() } });
  await audit({ action: "platform.oab_checked", userId: pc.userId, resourceType: "user", resourceId: userId, meta: pc.meta });
}

export async function blockedRobots(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.auditLog.count({ where: { action: "auth.register_robot", createdAt: { gte: new Date(Date.now() - 30 * DAY) } } });
}

export async function recentApiCalls(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.apiCall.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  const orgs = await db.organization.findMany({ where: { id: { in: rows.map((r) => r.organizationId) } }, select: { id: true, name: true } });
  const name = new Map(orgs.map((o) => [o.id, o.name]));
  return rows.map((r) => ({ ...r, organization: name.get(r.organizationId) ?? "—" }));
}

export const PAIRING_DAYS = 180;

export async function agentInstalls(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.boxLabRuntime.findMany({ orderBy: { lastHeartbeatAt: "desc" }, take: 100, select: { id: true, label: true, lastHeartbeatAt: true, apiKeyId: true, organization: { select: { name: true } } } });
  const keys = await db.apiKey.findMany({ where: { id: { in: rows.map((r) => r.apiKeyId).filter((x): x is string => Boolean(x)) } }, select: { id: true, createdAt: true, revokedAt: true } });
  const byId = new Map(keys.map((k) => [k.id, k]));
  return rows.map((r) => {
    const key = r.apiKeyId ? byId.get(r.apiKeyId) : undefined;
    return { id: r.id, label: r.label, office: r.organization.name, seenAt: r.lastHeartbeatAt, pairedAt: key?.createdAt ?? null, old: Boolean(key && !key.revokedAt && Date.now() - key.createdAt.getTime() > PAIRING_DAYS * DAY) };
  });
}

/** Revoga a credencial da instalação e a tira da lista. */
export async function retireInstall(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  const r = await db.boxLabRuntime.findUnique({ where: { id }, select: { apiKeyId: true, organizationId: true, label: true } });
  if (!r) throw new NotFoundError("Instalação não encontrada.");
  await db.$transaction(async (tx) => {
    if (r.apiKeyId) await tx.apiKey.updateMany({ where: { id: r.apiKeyId, organizationId: r.organizationId, revokedAt: null }, data: { revokedAt: new Date(), revokedById: pc.userId } });
    await tx.boxLabRuntime.delete({ where: { id } });
    await audit({ action: "platform.agent_retired", organizationId: r.organizationId, userId: pc.userId, resourceType: "box_runtime", resourceId: id, metadata: { label: r.label }, meta: pc.meta }, tx);
  });
}

export const RENEWAL_STAGES = { avisado: "Avisado", agendado: "Agendado", emitido: "Emitido", instalado: "Instalado" } as const;

export async function expiringCertificates(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const rows = await db.certificate.findMany({ where: { revokedAt: null, notAfter: { gt: new Date(now.getTime() - 30 * DAY), lte: new Date(now.getTime() + 45 * DAY) } }, orderBy: { notAfter: "asc" }, take: 50, select: { id: true, notAfter: true, organization: { select: { name: true } } } });
  const stages = new Map((await db.certificateRenewal.findMany({ where: { certificateId: { in: rows.map((r) => r.id) } } })).map((s) => [s.certificateId, s.stage]));
  return rows.map((r) => ({ id: r.id, office: r.organization.name, notAfter: r.notAfter, stage: stages.get(r.id) ?? "" }));
}
export async function setRenewalStage(pc: PlatformCtx, certificateId: string, stage: string) {
  await assertPlatform(pc);
  if (!(stage in RENEWAL_STAGES)) throw new ValidationError("Etapa inválida.");
  await db.certificateRenewal.upsert({ where: { certificateId }, create: { certificateId, stage }, update: { stage } });
}

export async function listIdeas(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.editorialIdea.findMany({ orderBy: { plannedOn: "asc" }, take: 60 });
}
export async function addIdea(pc: PlatformCtx, title: string, on: string) {
  await assertPlatform(pc);
  const t = title.trim().slice(0, 160);
  if (t.length < 5 || !isDate(on)) throw new ValidationError("Informe o título e a data.");
  await db.editorialIdea.create({ data: { title: t, plannedOn: new Date(on) } });
}
export async function removeIdea(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  await db.editorialIdea.deleteMany({ where: { id } });
}

/** Mudanças de administração com o valor de antes e o de depois. */
export async function changesBeforeAfter(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.auditLog.findMany({ where: { action: { startsWith: "platform." } }, orderBy: { createdAt: "desc" }, take: 300, select: { id: true, action: true, createdAt: true, metadata: true, user: { select: { name: true } } } });
  const show = (v: unknown) => (v && typeof v === "object" ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${x ?? "—"}`).join(", ") : String(v ?? "—"));
  return rows.flatMap((r) => {
    const m = r.metadata as { from?: unknown; to?: unknown } | null;
    return m && m.from !== undefined && m.to !== undefined ? [{ id: r.id, action: r.action, at: r.createdAt, by: r.user?.name ?? "—", from: show(m.from), to: show(m.to) }] : [];
  }).slice(0, 20);
}

/** Marca o próximo retorno conforme a etapa do escritório no funil. */
export async function applyFollowUp(cx: ComCtx, prospectId: string) {
  const p = await db.comProspect.findFirst({ where: { id: prospectId, deletedAt: null }, select: { stage: true } });
  if (!p) throw new NotFoundError("Escritório não encontrado.");
  const step = FOLLOW_UP[p.stage];
  if (!step) throw new ValidationError("Essa etapa não tem próximo passo no roteiro.");
  await addActivity(cx, prospectId, { kind: "NOTA", summary: step.note, outcome: null, nextActionAt: new Date(Date.now() + step.days * DAY) });
}
