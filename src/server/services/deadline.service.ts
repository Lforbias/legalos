import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { calculateDeadline } from "@/lib/deadlines/calculator";
import { dateToYmd, formatYmd, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { calcSchema, deadlineSchema, toDeadlineData, type CalcInput, type DeadlineInput } from "@/modules/deadlines/schemas";
import { assertCan, can, type TenantContext } from "@/server/context";
import { emitWebhookEvent } from "./webhook.service";
import { audit } from "./audit.service";
import { assertActiveMember, assertCaseVisible, caseVisibility, logCaseEvent } from "./case.service";
import { userNames } from "./members";
import { assertNoticeUsable } from "./notice-guard";
import { runWorkflows } from "./workflow.service";
import { notify } from "./notification.service";

type Status = (typeof import("@/modules/deadlines/schemas").DEADLINE_STATUSES)[number];

export type DeadlineFilters = { /** Título do prazo, processo ou (com `clients:read`) cliente. */ q?: string; status?: Status; caseId?: string; responsibleId?: string; overdue?: boolean; from?: string; to?: string; includeClosed?: boolean; page?: number };

/** Cálculo AUXILIAR: nunca define o prazo; o resultado precisa ser conferido e validado por um humano. */
export function calculateAuxiliary(ctx: TenantContext, raw: CalcInput) {
  assertCan(ctx, "deadlines:read");
  const i = calcSchema.parse(raw);
  return calculateDeadline({ startDate: i.startDate, days: Number(i.days), countType: i.countType, forensic: true });
}

const DEADLINES_PAGE = 300;

export async function listDeadlines(ctx: TenantContext, f: DeadlineFilters = {}) {
  assertCan(ctx, "deadlines:read");
  const and: Prisma.DeadlineWhereInput[] = [{ organizationId: ctx.organizationId }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }];
  const term = f.q?.trim().slice(0, 100);
  if (term) {
    const has = { contains: term, mode: "insensitive" as const };
    and.push({ OR: [{ title: has }, { case: { title: has } }, { case: { number: has } }, ...(can(ctx, "clients:read") ? [{ case: { parties: { some: { organizationId: ctx.organizationId, name: has } } } }] : [])] });
  }
  if (f.status) and.push({ status: f.status });
  else if (!f.includeClosed) and.push({ status: { in: ["DRAFT", "VALIDATED"] } });
  if (f.caseId) and.push({ caseId: f.caseId });
  if (f.responsibleId) and.push({ responsibleId: f.responsibleId });
  if (f.overdue) and.push({ status: { in: ["DRAFT", "VALIDATED"] }, dueDate: { lt: new Date(`${todayYmd(ctx.timezone)}T00:00:00Z`) } });
  if (f.from) and.push({ dueDate: { gte: new Date(`${f.from}T00:00:00Z`) } });
  if (f.to) and.push({ dueDate: { lte: new Date(`${f.to}T00:00:00Z`) } });
  const where: Prisma.DeadlineWhereInput = { AND: and };
  // Encerrados (cumprido/cancelado) vêm do mais recente para o mais antigo; os em aberto, do mais urgente.
  const dir = f.status === "FULFILLED" || f.status === "CANCELED" ? "desc" : "asc";
  const page = Math.max(1, Math.trunc(f.page ?? 1) || 1);
  const [total, rows] = await Promise.all([
    db.deadline.count({ where }),
    db.deadline.findMany({ where, orderBy: [{ dueDate: dir }, { id: "asc" }], skip: (page - 1) * DEADLINES_PAGE, take: DEADLINES_PAGE, include: { case: { select: { id: true, title: true, number: true } } } }),
  ]);
  const names = await userNames(ctx, rows.map((r) => r.responsibleId));
  return { total, page, pages: Math.max(1, Math.ceil(total / DEADLINES_PAGE)), truncated: total > rows.length, items:rows.map((r) => ({ ...r, responsibleName: r.responsibleId ? (names.get(r.responsibleId) ?? null) : null })) };
}

export async function getDeadline(ctx: TenantContext, id: string) {
  assertCan(ctx, "deadlines:read");
  const d = await db.deadline.findFirst({
    where: { id, organizationId: ctx.organizationId, case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } },
    include: { case: { select: { id: true, title: true, number: true } } },
  });
  if (!d) throw new NotFoundError("Prazo não encontrado.");
  const names = await userNames(ctx, [d.responsibleId, d.validatedById, d.createdById]);
  const n = (x: string | null) => (x ? (names.get(x) ?? null) : null);
  const [sourceNotice, reopenings] = await Promise.all([
    d.sourceNoticeId ? db.courtNotice.findFirst({ where: { id: d.sourceNoticeId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, title: true, content: true, publishedAt: true } }) : null,
    db.auditLog.findMany({ where: { organizationId: ctx.organizationId, resourceType: "deadline", resourceId: id, action: "deadline.reopen" }, orderBy: { createdAt: "asc" }, select: { createdAt: true, metadata: true, user: { select: { name: true } } } }),
  ]);
  const reopened = reopenings.map((r) => ({ at: r.createdAt, by: r.user?.name ?? null, reason: String((r.metadata as { reason?: string } | null)?.reason ?? "") }));
  return { ...d, responsibleName: n(d.responsibleId), validatedByName: n(d.validatedById), createdByName: n(d.createdById), sourceNotice, reopened };
}

export async function createDeadline(ctx: TenantContext, raw: DeadlineInput, opts: { sourceNoticeId?: string; triageId?: string; surface?: "legacy" | "v3" } = {}) {
  assertCan(ctx, "deadlines:write");
  const data = toDeadlineData(deadlineSchema.parse(raw));
  await assertCaseVisible(ctx, data.caseId);
  if (data.responsibleId) await assertActiveMember(ctx, data.responsibleId);
  if (opts.sourceNoticeId) await assertNoticeUsable(ctx, opts.sourceNoticeId, opts.surface, opts.triageId || opts.surface === "v3" ? data.caseId : undefined);
  if (opts.triageId && !opts.sourceNoticeId) throw new ConflictError("A triagem exige uma comunicação de origem.");
  const created = await db.$transaction(async (tx) => {
    if (opts.triageId) {
      const claimed = await tx.noticeTriage.updateMany({ where: { id: opts.triageId, organizationId: ctx.organizationId, noticeId: opts.sourceNoticeId, status: "DRAFT" }, data: { status: "VALIDATED", validatedById: ctx.userId, validatedAt: new Date() } });
      if (claimed.count !== 1) throw new ConflictError("A triagem já foi encerrada. Atualize a página.");
    }
    // todo prazo nasce como RASCUNHO: só vale como definitivo após validação humana
    const d = await tx.deadline.create({ data: { ...data, organizationId: ctx.organizationId, createdById: ctx.userId, status: "DRAFT", source: "MANUAL", sourceNoticeId: opts.sourceNoticeId ?? null } });
    await logCaseEvent(tx, ctx, d.caseId, { kind: "DEADLINE_CREATED", title: `Prazo cadastrado (aguardando validação): ${d.title}`, description: `Data fatal: ${dateToYmd(d.dueDate).split("-").reverse().join("/")}.` });
    await audit({ action: "deadline.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "deadline", resourceId: d.id, meta: ctx.meta }, tx);
    if (opts.triageId) {
      await tx.noticeTriage.update({ where: { id: opts.triageId }, data: { deadlineId: d.id } });
      await audit({ action: "notice.triage_validate", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", resourceId: opts.sourceNoticeId, metadata: { deadlineId: d.id }, meta: ctx.meta }, tx);
    }
    return d;
  });
  await emitWebhookEvent(ctx.organizationId, "deadline.created", { deadlineId: created.id, caseId: created.caseId, dueDate: dateToYmd(created.dueDate) });
  return created;
}

export async function updateDeadline(ctx: TenantContext, id: string, raw: DeadlineInput) {
  assertCan(ctx, "deadlines:write");
  const data = toDeadlineData(deadlineSchema.parse(raw));
  const cur = await getDeadline(ctx, id);
  if (cur.status === "FULFILLED" || cur.status === "CANCELED") throw new ConflictError("Prazos cumpridos ou cancelados não podem ser editados.");
  // o prazo pertence ao processo em que nasceu: trocar de processo (ou de cliente) é cancelar e cadastrar outro
  if (data.caseId !== cur.caseId) throw new ConflictError("O processo de um prazo não pode ser alterado. Cancele este e cadastre no processo certo.");
  if (data.responsibleId) await assertActiveMember(ctx, data.responsibleId);
  const datesChanged = dateToYmd(data.dueDate) !== dateToYmd(cur.dueDate);
  // mudar a data fatal invalida a validação anterior: precisa ser validado de novo
  const revalidate = cur.status === "VALIDATED" && datesChanged;
  await db.$transaction(async (tx) => {
    await tx.deadline.update({
      where: { id },
      data: { ...data, ...(revalidate ? { status: "DRAFT", validatedById: null, validatedAt: null } : {}) },
    });
    if (datesChanged) await logCaseEvent(tx, ctx, data.caseId, { kind: "DEADLINE_UPDATED", title: `Data do prazo alterada: ${data.title}`, description: revalidate ? "A validação anterior foi desfeita; é preciso validar novamente." : null });
    await audit({ action: "deadline.update", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "deadline", resourceId: id, metadata: { datesChanged, revalidate }, meta: ctx.meta }, tx);
  });
  return { revalidate };
}

async function transition(ctx: TenantContext, id: string, from: Status[], to: Status, action: string, extra: Prisma.DeadlineUncheckedUpdateInput, eventTitle: string, reason?: string) {
  const cur = await getDeadline(ctx, id);
  if (!from.includes(cur.status)) throw new ConflictError("Esta ação não é possível no estado atual do prazo.");
  await db.$transaction(async (tx) => {
    // updateMany com o estado esperado protege contra duas ações simultâneas
    const r = await tx.deadline.updateMany({ where: { id, organizationId: ctx.organizationId, status: cur.status }, data: { status: to, ...extra } });
    if (r.count !== 1) throw new ConflictError("O prazo foi alterado por outra pessoa. Recarregue a página.");
    await logCaseEvent(tx, ctx, cur.caseId, { kind: action.replace(".", "_").toUpperCase(), title: `${eventTitle}: ${cur.title}`, description: reason ?? cur.notes });
    await audit({ action, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "deadline", resourceId: id, metadata: { from: cur.status, to, ...(reason ? { reason } : {}) }, meta: ctx.meta }, tx);
  });
  return cur;
}

/** Quem pode validar este prazo (e, em processo sigiloso, também vê o processo), sem contar quem pergunta. */
export async function deadlineValidators(ctx: TenantContext, id: string): Promise<{ id: string; name: string; responsible: boolean }[]> {
  assertCan(ctx, "deadlines:read");
  const d = await db.deadline.findFirst({
    where: { id, organizationId: ctx.organizationId, case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } },
    select: { responsibleId: true, case: { select: { confidential: true, members: { select: { userId: true } } } } },
  });
  if (!d) throw new NotFoundError("Prazo não encontrado.");
  const rows = await db.membership.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: "ACTIVE",
      userId: { not: ctx.userId },
      user: { disabledAt: null },
      role: { permissions: { has: "deadlines:validate" } },
      ...(d.case.confidential ? { OR: [{ userId: { in: d.case.members.map((m) => m.userId) } }, { role: { permissions: { has: "organization:manage" } } }] } : {}),
    },
    select: { user: { select: { id: true, name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return rows.map((r) => ({ id: r.user.id, name: r.user.name, responsible: r.user.id === d.responsibleId }));
}

/** "Avisar": notifica o responsável pelo prazo, se ele puder validar; senão, todos que podem. */
export async function requestDeadlineValidation(ctx: TenantContext, id: string): Promise<{ names: string[] }> {
  const validators = await deadlineValidators(ctx, id);
  const d = await getDeadline(ctx, id);
  if (d.status !== "DRAFT") throw new ConflictError("Este prazo não está aguardando validação.");
  const responsible = validators.filter((v) => v.responsible);
  const targets = responsible.length ? responsible : validators;
  if (!targets.length) throw new ValidationError("Ninguém mais no escritório pode validar este prazo. Fale com quem administra o escritório.");
  await notify(targets.map((v) => ({
    organizationId: ctx.organizationId,
    userId: v.id,
    kind: "deadline.validation-request",
    title: `Prazo aguardando validação: ${d.title}`,
    body: `Data fatal: ${formatYmd(dateToYmd(d.dueDate))}`,
    link: `/prazos/${id}`,
    dedupeKey: `deadline-validate:${id}:${v.id}:${todayYmd(ctx.timezone)}`,
  })));
  return { names: targets.map((v) => v.name) };
}

/** Validação humana: transforma o rascunho em prazo definitivo. Exige permissão específica. */
export async function validateDeadline(ctx: TenantContext, id: string) {
  assertCan(ctx, "deadlines:validate");
  const cur = await transition(ctx, id, ["DRAFT"], "VALIDATED", "deadline.validate", { validatedById: ctx.userId, validatedAt: new Date() }, "Prazo validado");
  if (cur.responsibleId && cur.responsibleId !== ctx.userId) {
    await notify({ organizationId: ctx.organizationId, userId: cur.responsibleId, kind: "deadline.validated", title: `Prazo validado: ${cur.title}`, link: `/prazos/${id}`, dedupeKey: `deadline-validated:${id}:${dateToYmd(cur.dueDate)}` });
  }
  await runWorkflows(ctx, "DEADLINE_VALIDATED", { type: "deadline", id, userId: ctx.userId, label: cur.title, baseDate: dateToYmd(cur.dueDate), caseId: cur.caseId });
}

export async function fulfillDeadline(ctx: TenantContext, id: string) {
  assertCan(ctx, "deadlines:write");
  await transition(ctx, id, ["VALIDATED"], "FULFILLED", "deadline.fulfill", { fulfilledAt: new Date() }, "Prazo cumprido");
}

export async function cancelDeadline(ctx: TenantContext, id: string) {
  assertCan(ctx, "deadlines:write");
  await transition(ctx, id, ["DRAFT", "VALIDATED"], "CANCELED", "deadline.cancel", {}, "Prazo cancelado");
}

/** Cumprido ou cancelado volta a ficar pendente; fica registrado quem reabriu e por quê. */
export async function reopenDeadline(ctx: TenantContext, id: string, reason: string) {
  assertCan(ctx, "deadlines:write");
  const why = reason.trim();
  if (why.length < 3 || why.length > 500) throw new ValidationError("Informe o motivo da reabertura (3 a 500 caracteres).");
  const cur = await getDeadline(ctx, id);
  // quem já tinha validado continua valendo; o que nunca foi validado volta a aguardar validação
  await transition(ctx, id, ["FULFILLED", "CANCELED"], cur.validatedAt ? "VALIDATED" : "DRAFT", "deadline.reopen", { fulfilledAt: null }, "Prazo reaberto", why);
}

export async function listDeadlinesForCase(ctx: TenantContext, caseId: string) {
  await assertCaseVisible(ctx, caseId);
  return listDeadlines(ctx, { caseId, includeClosed: true });
}
