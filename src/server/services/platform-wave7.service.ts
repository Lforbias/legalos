/** Admin e Comercial: juntar repetidos, problemas conhecidos, alertas vistos e números de uso. */
import { duplicateGroups } from "@/lib/admin/duplicates";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { sql } from "@/server/audience/store";
import { audit } from "./audit.service";
import type { ComCtx } from "./comercial.service";
import { assertPlatform, type PlatformCtx } from "./platform.service";

const DAY = 86_400_000;

export async function duplicateProspects(cx: ComCtx) {
  if (cx.role !== "GERENTE") return [];
  const rows = await db.comProspect.findMany({ where: { deletedAt: null }, select: { id: true, name: true, phone: true, stage: true }, orderBy: { createdAt: "asc" }, take: 3000 });
  return duplicateGroups(rows).slice(0, 20);
}

/** Leva contatos, histórico e propostas para o que fica; o outro sai da lista. */
export async function mergeProspects(cx: ComCtx, keepId: string, dropId: string) {
  if (cx.role !== "GERENTE") throw new ForbiddenError("Só o gerente comercial pode juntar cadastros.");
  if (keepId === dropId) throw new ValidationError("Escolha dois cadastros diferentes.");
  const [keep, drop] = await Promise.all([keepId, dropId].map((id) => db.comProspect.findFirst({ where: { id, deletedAt: null } })));
  if (!keep || !drop) throw new NotFoundError("Escritório não encontrado.");
  const fill = Object.fromEntries((["cnpj", "phone", "whatsapp", "email", "website", "ownerId", "notes"] as const).filter((k) => !keep[k] && drop[k]).map((k) => [k, drop[k]]));
  await db.$transaction([
    db.comContact.updateMany({ where: { prospectId: dropId }, data: { prospectId: keepId } }),
    db.comActivity.updateMany({ where: { prospectId: dropId }, data: { prospectId: keepId } }),
    db.comProposal.updateMany({ where: { prospectId: dropId }, data: { prospectId: keepId } }),
    // o CNPJ sai do apagado antes de entrar no que fica (é único)
    db.comProspect.update({ where: { id: dropId }, data: { deletedAt: new Date(), cnpj: null } }),
    db.comProspect.update({ where: { id: keepId }, data: { ...fill, doNotContact: keep.doNotContact || drop.doNotContact, tags: [...new Set([...keep.tags, ...drop.tags])] } }),
  ]);
  await audit({ action: "comercial.prospect_merge", userId: cx.userId, resourceType: "com_prospect", resourceId: keepId, metadata: { dropId }, meta: cx.meta });
}

/** O que o usuário vê antes de reportar. Só texto escrito pelo dono da plataforma. */
export const listKnownIssues = () => db.knownIssue.findMany({ orderBy: { createdAt: "desc" }, take: 10, select: { id: true, title: true, note: true } });

export async function addKnownIssue(pc: PlatformCtx, title: string, note: string) {
  await assertPlatform(pc);
  const t = title.trim().slice(0, 140);
  if (t.length < 5) throw new ValidationError("Descreva o problema em uma frase.");
  await db.knownIssue.create({ data: { title: t, note: note.trim().slice(0, 500) } });
}

export async function removeKnownIssue(pc: PlatformCtx, id: string) {
  await assertPlatform(pc);
  await db.knownIssue.deleteMany({ where: { id } });
}

export async function ackAlert(pc: PlatformCtx, key: string) {
  await assertPlatform(pc);
  await db.opsAlert.updateMany({ where: { key, ackedAt: null }, data: { ackedAt: new Date() } });
}

export async function certificateDiary(pc: PlatformCtx) {
  await assertPlatform(pc);
  const rows = await db.certificateUsage.findMany({ orderBy: { createdAt: "desc" }, take: 40, select: { id: true, createdAt: true, purpose: true, certificateId: true, organization: { select: { name: true } } } });
  return rows.map((r) => ({ id: r.id, at: r.createdAt, office: r.organization.name, certificate: r.certificateId.slice(0, 8), purpose: r.purpose }));
}

/** O que cada grupo fez nos 7 primeiros dias. É comparação, não prova de causa. */
export async function payerHabits(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  const orgs = await db.organization.findMany({ where: { deletedAt: null, isTestAccount: false, createdAt: { lt: new Date(now.getTime() - 7 * DAY) } }, select: { id: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 500 });
  const paid = new Set((await db.billingInvoice.findMany({ where: { organizationId: { in: orgs.map((o) => o.id) }, paidAt: { not: null } }, select: { organizationId: true } })).map((i) => i.organizationId));
  const groups = { paid: { offices: 0, clients: 0, cases: 0, members: 0 }, unpaid: { offices: 0, clients: 0, cases: 0, members: 0 } };
  for (const o of orgs) {
    const first = { organizationId: o.id, createdAt: { lt: new Date(o.createdAt.getTime() + 7 * DAY) } };
    const [clients, cases, members] = await Promise.all([db.client.count({ where: first }), db.case.count({ where: first }), db.membership.count({ where: first })]);
    const g = paid.has(o.id) ? groups.paid : groups.unpaid;
    g.offices++;
    g.clients += clients;
    g.cases += cases;
    g.members += members;
  }
  const average = (g: typeof groups.paid) => ({ offices: g.offices, clients: g.offices ? g.clients / g.offices : 0, cases: g.offices ? g.cases / g.offices : 0, members: g.offices ? g.members / g.offices : 0 });
  return { paid: average(groups.paid), unpaid: average(groups.unpaid) };
}

/** Participava da comunidade e parou há mais de 30 dias. */
export async function fadingMembers(pc: PlatformCtx, now = new Date()) {
  await assertPlatform(pc);
  return sql<{ id: string; name: string; last: Date; total: number }>(
    `SELECT m.id, m.name, max(a.created_at) last, count(*)::int total
     FROM audience_members m JOIN (
       SELECT member_id, created_at FROM audience_questions UNION ALL SELECT member_id, created_at FROM audience_replies UNION ALL SELECT member_id, created_at FROM audience_comments
     ) a ON a.member_id=m.id
     WHERE NOT m.blocked GROUP BY m.id, m.name HAVING max(a.created_at)<$1 ORDER BY 4 DESC, 3 DESC LIMIT 15`,
    new Date(now.getTime() - 30 * DAY),
  );
}

export async function postResults(pc: PlatformCtx) {
  await assertPlatform(pc);
  return sql<{ id: string; title: string; comments: number; yes: number; no: number }>(
    `SELECT p.id, p.title, (SELECT count(*)::int FROM audience_comments c WHERE c.post_id=p.id AND c.status='approved') comments, COALESCE(v.yes,0) yes, COALESCE(v."no",0) "no"
     FROM audience_posts p LEFT JOIN post_votes v ON v.slug=p.slug WHERE p.status='published' ORDER BY p.published_at DESC LIMIT 30`,
  );
}
