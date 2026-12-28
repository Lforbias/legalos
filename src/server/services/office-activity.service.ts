import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { can, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";
import { userNames } from "./members";
import { taskVisibility } from "./task.service";

/**
 * Painel lateral "Atividades do escritório": linha do tempo do que aconteceu há pouco, só leitura.
 * Reaproveita os próprios registros (tarefas, prazos, andamentos, documentos, conversas vinculadas) em vez de
 * uma tabela nova: cada fonte é consultada com o filtro do escritório + permissão + sigilo de processo do usuário,
 * e o resultado é mesclado por data (mais recente primeiro). Paginação por cursor de data (`before`).
 */
export type OfficeActivityKind = "TASK_CREATED" | "TASK_DONE" | "DEADLINE_CREATED" | "CASE_EVENT" | "DOCUMENT_ADDED" | "CONVERSATION_LINKED";

export type OfficeActivityItem = {
  id: string;
  kind: OfficeActivityKind;
  at: string;
  actorName: string | null;
  text: string;
  subject: string;
  href: string;
};

export const OFFICE_ACTIVITY_PAGE = 20;
const MAX_PAGE = 50;

export async function listOfficeActivities(ctx: TenantContext, opts: { before?: Date | null; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? OFFICE_ACTIVITY_PAGE, 1), MAX_PAGE);
  const before = opts.before && !Number.isNaN(opts.before.getTime()) ? opts.before : null;
  const org = ctx.organizationId;
  const take = limit + 1;
  const lt = (field: string): Record<string, unknown> => (before ? { [field]: { lt: before } } : {});
  const caseOk: Prisma.CaseWhereInput = { AND: [{ deletedAt: null }, caseVisibility(ctx)] };

  type Raw = { id: string; kind: OfficeActivityKind; at: Date; actorId: string | null; text: string; subject: string; href: string };

  const sources: Promise<Raw[]>[] = [];

  if (can(ctx, "tasks:read")) {
    const base: Prisma.TaskWhereInput = { organizationId: org, deletedAt: null, AND: [taskVisibility(ctx)] };
    sources.push(
      db.task
        .findMany({ where: { ...base, ...lt("createdAt") }, orderBy: { createdAt: "desc" }, take, select: { id: true, title: true, createdAt: true, createdById: true } })
        .then((rows) => rows.map((r) => ({ id: `tc:${r.id}`, kind: "TASK_CREATED" as const, at: r.createdAt, actorId: r.createdById, text: "criou a tarefa", subject: r.title, href: `/tarefas/${r.id}` }))),
      db.task
        .findMany({ where: { ...base, status: "DONE", completedAt: before ? { lt: before } : { not: null } }, orderBy: { completedAt: "desc" }, take, select: { id: true, title: true, completedAt: true, assigneeId: true } })
        .then((rows) => rows.flatMap((r) => (r.completedAt ? [{ id: `td:${r.id}`, kind: "TASK_DONE" as const, at: r.completedAt, actorId: r.assigneeId, text: "concluiu a tarefa", subject: r.title, href: `/tarefas/${r.id}` }] : []))),
    );
  }
  if (can(ctx, "deadlines:read")) {
    sources.push(
      db.deadline
        .findMany({ where: { organizationId: org, case: caseOk, ...lt("createdAt") }, orderBy: { createdAt: "desc" }, take, select: { id: true, title: true, createdAt: true, createdById: true } })
        .then((rows) => rows.map((r) => ({ id: `dl:${r.id}`, kind: "DEADLINE_CREATED" as const, at: r.createdAt, actorId: r.createdById, text: "cadastrou o prazo", subject: r.title, href: `/prazos/${r.id}` }))),
    );
  }
  if (can(ctx, "cases:read")) {
    sources.push(
      db.caseEvent
        .findMany({ where: { organizationId: org, case: caseOk, ...lt("createdAt") }, orderBy: { createdAt: "desc" }, take, select: { id: true, caseId: true, title: true, createdAt: true, createdById: true, case: { select: { title: true } } } })
        .then((rows) => rows.map((r) => ({ id: `ce:${r.id}`, kind: "CASE_EVENT" as const, at: r.createdAt, actorId: r.createdById, text: "registrou andamento", subject: `${r.title} · ${r.case.title}`, href: `/processos/${r.caseId}` }))),
    );
  }
  if (can(ctx, "documents:read")) {
    sources.push(
      db.document
        .findMany({
          where: { organizationId: org, deletedAt: null, OR: [{ caseId: null }, { case: caseOk }], ...lt("createdAt") },
          orderBy: { createdAt: "desc" },
          take,
          select: { id: true, name: true, createdAt: true, uploadedById: true },
        })
        .then((rows) => rows.map((r) => ({ id: `dc:${r.id}`, kind: "DOCUMENT_ADDED" as const, at: r.createdAt, actorId: r.uploadedById, text: "adicionou o documento", subject: r.name, href: `/documentos/${r.id}` }))),
    );
  }
  if (can(ctx, "cases:read") && can(ctx, "whatsapp:read")) {
    sources.push(
      db.whatsappConversationCase
        .findMany({
          where: { organizationId: org, case: caseOk, ...lt("createdAt") },
          orderBy: { createdAt: "desc" },
          take,
          select: { conversationId: true, caseId: true, createdAt: true, case: { select: { title: true } }, conversation: { select: { contactName: true } } },
        })
        .then((rows) =>
          rows.map((r) => ({ id: `cv:${r.conversationId}:${r.caseId}`, kind: "CONVERSATION_LINKED" as const, at: r.createdAt, actorId: null, text: "vinculou uma conversa", subject: `${r.conversation.contactName ?? "Contato"} · ${r.case.title}`, href: `/processos/${r.caseId}` })),
        ),
    );
  }

  const merged = (await Promise.all(sources)).flat().sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1));
  const page = merged.slice(0, limit);
  const names = await userNames(ctx, page.map((p) => p.actorId));
  const items: OfficeActivityItem[] = page.map((p) => ({
    id: p.id,
    kind: p.kind,
    at: p.at.toISOString(),
    actorName: p.actorId ? (names.get(p.actorId) ?? null) : null,
    text: p.text,
    subject: p.subject,
    href: p.href,
  }));
  return { items, nextBefore: merged.length > limit && page.length ? (page[page.length - 1]?.at.toISOString() ?? null) : null };
}
