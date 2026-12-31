/** Admin do SaaS: listas salvas, etiqueta em lote, andamento das propostas e resultado dos códigos. */
import { db } from "@/lib/db/client";
import { sendMailSafe } from "@/lib/mail/mailer";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { audit } from "./audit.service";
import { assertPlatform, listOrganizations, type PlatformCtx } from "./platform.service";
import { parseTags } from "./platform-tools.service";

const VIEW_KEYS = ["q", "situacao", "etiqueta", "equipe"];

export async function listSavedViews(pc: PlatformCtx) {
  await assertPlatform(pc);
  return db.adminSavedView.findMany({ orderBy: { name: "asc" }, take: 30 });
}

export async function saveView(pc: PlatformCtx, name: string, query: string) {
  await assertPlatform(pc);
  const n = name.replace(/\s+/g, " ").trim().slice(0, 40);
  // só os filtros conhecidos entram na lista salva
  const clean = new URLSearchParams([...new URLSearchParams(query.slice(0, 400))].filter(([k, v]) => VIEW_KEYS.includes(k) && v)).toString();
  if (n.length < 2) throw new ValidationError("Dê um nome à lista.");
  if (!clean) throw new ValidationError("Aplique um filtro antes de salvar a lista.");
  await db.adminSavedView.upsert({ where: { name: n }, create: { name: n, query: clean }, update: { query: clean } });
}

export async function deleteView(pc: PlatformCtx, name: string) {
  await assertPlatform(pc);
  await db.adminSavedView.deleteMany({ where: { name } });
}

export type OfficeFilter = { q?: string; status?: "active" | "suspended" | "test"; tag?: string; team?: string };

/** Junta a etiqueta a todos os escritórios que o filtro atual mostra. */
export async function tagFiltered(pc: PlatformCtx, filter: OfficeFilter, tag: string) {
  await assertPlatform(pc);
  const [clean] = parseTags(tag);
  if (!clean) throw new ValidationError("Escreva a etiqueta.");
  if (!Object.values(filter).some(Boolean)) throw new ValidationError("Filtre a lista antes de etiquetar em lote.");
  const { items } = await listOrganizations(pc, filter);
  let changed = 0;
  for (const o of items) {
    if (o.adminTags.some((t) => t.toLowerCase() === clean.toLowerCase())) continue;
    await db.organization.update({ where: { id: o.id }, data: { adminTags: parseTags([...o.adminTags, clean].join(",")) } });
    changed++;
  }
  await audit({ action: "platform.org_tags_bulk", userId: pc.userId, resourceType: "organization", metadata: { tag: clean, changed }, meta: pc.meta });
  return changed;
}

/** Devolve a proposta para quem propôs, com o que falta. Ela sai da fila até voltar. */
export async function requestChange(pc: PlatformCtx, id: string, text: string) {
  await assertPlatform(pc);
  const change = text.trim().slice(0, 2000);
  if (change.length < 5) throw new ValidationError("Escreva o que precisa mudar.");
  const r = await db.changeProposal.updateMany({ where: { id, status: "PENDING" }, data: { changeRequest: change } });
  if (!r.count) throw new NotFoundError("Essa proposta já foi decidida ou não existe.");
  await audit({ action: "platform.proposal.change", userId: pc.userId, resourceType: "change_proposal", resourceId: id, meta: pc.meta });
  const to = process.env.APPROVALS_NOTIFY_EMAIL?.trim();
  if (to) await sendMailSafe({ to, subject: "[LegalOS] Ajuste pedido em uma proposta", text: `${change}\n\nMensagem automática, não responda.` });
}

export async function backToQueue(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  await db.changeProposal.updateMany({ where: { id, status: "PENDING" }, data: { changeRequest: null } });
}

export async function setScore(pc: PlatformCtx, id: string, impact: number, effort: number) {
  await assertPlatform(pc);
  if (![impact, effort].every((n) => Number.isInteger(n) && n >= 1 && n <= 3)) throw new ValidationError("Escolha impacto e esforço.");
  await db.changeProposal.updateMany({ where: { id, status: "PENDING" }, data: { impact, effort } });
}

/** Maior impacto e menor esforço primeiro; sem nota fica no fim, na ordem de chegada. */
export function byPriority<T extends { impact: number | null; effort: number | null }>(rows: T[]): T[] {
  const score = (p: T) => (p.impact && p.effort ? p.impact / p.effort : 0);
  return [...rows].sort((a, b) => score(b) - score(a));
}

export const REVIEW_AFTER_DAYS = 7;

export async function dueReviews(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  return db.changeProposal.findMany({ where: { status: "DONE", reviewedAt: null, doneAt: { lte: new Date(now.getTime() - REVIEW_AFTER_DAYS * 86_400_000) } }, orderBy: { doneAt: "asc" }, take: 30 });
}

export async function reviewProposal(pc: PlatformCtx, id: string, note: string) {
  await assertPlatform(pc);
  const reviewNote = note.trim().slice(0, 2000);
  if (reviewNote.length < 3) throw new ValidationError("Escreva o que aconteceu depois da mudança.");
  const r = await db.changeProposal.updateMany({ where: { id, status: "DONE" }, data: { reviewNote, reviewedAt: new Date() } });
  if (!r.count) throw new NotFoundError("Proposta não encontrada.");
}

/** Por campanha: quantos códigos, quantos resgates e quantos escritórios chegaram a pagar. */
export async function campaignResults(pc: PlatformCtx) {
  await assertPlatform(pc);
  const codes = await db.giftCode.findMany({ select: { label: true, redemptions: { where: { status: "APPLIED" }, select: { organizationId: true } } } });
  const ids = [...new Set(codes.flatMap((c) => c.redemptions.map((r) => r.organizationId)).filter((x): x is string => Boolean(x)))];
  const paid = new Set((await db.billingInvoice.findMany({ where: { organizationId: { in: ids }, paidAt: { not: null } }, select: { organizationId: true } })).map((i) => i.organizationId));
  const by = new Map<string, { codes: number; used: number; offices: Set<string> }>();
  for (const c of codes) {
    const row = by.get(c.label) ?? { codes: 0, used: 0, offices: new Set<string>() };
    row.codes++;
    row.used += c.redemptions.length;
    for (const r of c.redemptions) if (r.organizationId) row.offices.add(r.organizationId);
    by.set(c.label, row);
  }
  return [...by].map(([label, r]) => ({ label, codes: r.codes, used: r.used, paying: [...r.offices].filter((o) => paid.has(o)).length })).sort((a, b) => b.used - a.used || a.label.localeCompare(b.label, "pt-BR"));
}
