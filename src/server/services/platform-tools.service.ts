/** Admin do SaaS: etiquetas de escritório, bloqueio de cadastro, respostas prontas, adiamento e exportação. */
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { createProposal } from "./approvals.service";
import { audit } from "./audit.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

export function parseTags(text: string): string[] {
  return [...new Set(text.split(",").map((t) => t.replace(/\s+/g, " ").trim().slice(0, 24)).filter(Boolean))].slice(0, 8);
}

export async function setOfficeTags(pc: PlatformCtx, orgId: string, text: string) {
  await assertPlatform(pc);
  const r = await db.organization.updateMany({ where: { id: orgId, deletedAt: null }, data: { adminTags: parseTags(text) } });
  if (!r.count) throw new NotFoundError("Escritório não encontrado.");
  await audit({ action: "platform.org_tags", organizationId: orgId, userId: pc.userId, resourceType: "organization", resourceId: orgId, meta: pc.meta });
}

export async function allOfficeTags(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.organization.findMany({ where: { deletedAt: null }, select: { adminTags: true } });
  return [...new Set(rows.flatMap((r) => r.adminTags))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export async function listBlockedEmails(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.blockedEmail.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
}

export async function blockEmail(pc: PlatformCtx, raw: string, reason: string) {
  await assertPlatform(pc);
  const value = raw.trim().toLowerCase().replace(/^@/, "");
  if (!/^([^\s@]+@)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value)) throw new ValidationError("Digite um e-mail ou um domínio, como exemplo.com.");
  // domínios que todo mundo usa: bloquear inteiro fecharia a porta para clientes
  if (["gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "yahoo.com.br", "icloud.com", "uol.com.br"].includes(value)) throw new ValidationError("Esse domínio é de uso geral. Bloqueie o e-mail específico.");
  await db.blockedEmail.upsert({ where: { value }, create: { value, reason: reason.trim().slice(0, 200) || null }, update: { reason: reason.trim().slice(0, 200) || null } });
  await audit({ action: "platform.signup_block", userId: pc.userId, resourceType: "blocked_email", meta: pc.meta });
}

export async function unblockEmail(pc: PlatformCtx, value: string) {
  await assertPlatform(pc);
  await db.blockedEmail.deleteMany({ where: { value } });
  await audit({ action: "platform.signup_unblock", userId: pc.userId, resourceType: "blocked_email", meta: pc.meta });
}

export async function listCannedReplies(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.cannedReply.findMany({ orderBy: { title: "asc" }, take: 100 });
}

export async function createCannedReply(pc: PlatformCtx, title: string, body: string) {
  await assertPlatform(pc);
  const t = title.trim().slice(0, 80);
  const b = body.trim().slice(0, 2000);
  if (t.length < 3 || b.length < 3) throw new ValidationError("Preencha o nome e o texto da resposta.");
  await db.cannedReply.create({ data: { title: t, body: b } });
}

export async function deleteCannedReply(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  await db.cannedReply.deleteMany({ where: { id } });
}

export async function proposalFromReport(pc: PlatformCtx, reportId: string) {
  await assertPlatform(pc);
  const report = await db.feedbackReport.findUnique({ where: { id: reportId }, select: { description: true, pageUrl: true, kind: true } });
  if (!report) throw new NotFoundError("Reporte não encontrado.");
  const first = report.description.replace(/\s+/g, " ").trim().slice(0, 100);
  const marker = `Reporte ${reportId.slice(0, 8)}`;
  if (await db.changeProposal.count({ where: { summary: { contains: marker } } })) throw new ValidationError("Este reporte já virou proposta.");
  await createProposal({ title: `${report.kind === "PROBLEM" ? "Corrigir" : "Melhorar"}: ${first}`, summary: `${report.description}\n\nPágina: ${report.pageUrl}\n${marker}`.slice(0, 4000), area: "Reportes" });
  await audit({ action: "platform.report_to_proposal", userId: pc.userId, resourceType: "feedback_report", resourceId: reportId, meta: pc.meta });
}

/** `days` nulo traz a proposta de volta na hora. */
export async function snoozeProposal(pc: PlatformCtx, id: string, until: string | null) {
  await assertPlatform(pc);
  const date = until ? new Date(`${until}T08:00:00-03:00`) : null;
  if (date && !(date.getTime() > Date.now())) throw new ValidationError("Escolha uma data daqui para a frente.");
  const r = await db.changeProposal.updateMany({ where: { id, status: "PENDING" }, data: { snoozedUntil: date } });
  if (!r.count) throw new NotFoundError("Essa proposta já foi decidida ou não existe.");
}

/** Planilha CSV: célula que começa como fórmula ganha apóstrofo para o Excel não executar. */
export function csv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
}

export async function exportOffices(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.organization.findMany({ where: { deletedAt: null }, orderBy: { createdAt: "desc" }, select: { name: true, slug: true, createdAt: true, suspendedAt: true, isTestAccount: true, adminTags: true, _count: { select: { memberships: { where: { status: "ACTIVE" } } } } } });
  await audit({ action: "platform.export_offices", userId: pc.userId, resourceType: "organization", metadata: { count: rows.length }, meta: pc.meta });
  return csv([["Escritório", "Identificador", "Criado em", "Situação", "Conta de teste", "Etiquetas", "Membros"], ...rows.map((o) => [o.name, o.slug, o.createdAt.toISOString().slice(0, 10), o.suspendedAt ? "Suspenso" : "Ativo", o.isTestAccount ? "Sim" : "Não", o.adminTags.join(", "), o._count.memberships])]);
}

export const EXPORT_LIMIT = 20_000;

export async function exportAudit(pc: PlatformCtx, from: string, to: string) {
  await assertPlatform(pc);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from) || !day.test(to)) throw new ValidationError("Escolha as duas datas.");
  const range = { gte: new Date(`${from}T00:00:00-03:00`), lt: new Date(new Date(`${to}T00:00:00-03:00`).getTime() + 86_400_000) };
  if (!(range.lt > range.gte)) throw new ValidationError("A data final vem antes da inicial.");
  const rows = await db.auditLog.findMany({ where: { createdAt: range }, orderBy: { createdAt: "asc" }, take: EXPORT_LIMIT, select: { createdAt: true, action: true, result: true, ipAddress: true, organization: { select: { name: true } }, user: { select: { email: true } } } });
  await audit({ action: "platform.export_audit", userId: pc.userId, resourceType: "audit_log", metadata: { from, to, count: rows.length }, meta: pc.meta });
  return csv([["Quando (UTC)", "Ação", "Resultado", "Escritório", "Usuário", "IP"], ...rows.map((r) => [r.createdAt.toISOString(), r.action, r.result, r.organization?.name ?? "", r.user?.email ?? "", r.ipAddress]), ...(rows.length === EXPORT_LIMIT ? [["Limite atingido: escolha um período menor para ver o restante."]] : [])]);
}
