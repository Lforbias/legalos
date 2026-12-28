import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { addDays, dateToYmd, formatYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { dayStatus } from "@/lib/deadlines/calculator";
import { logger } from "@/lib/logging/logger";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible, caseVisibility, logCaseEvent } from "./case.service";
import { isUniqueViolation } from "./db-errors";
import { userNames } from "./members";
import { notify } from "./notification.service";

/**
 * Passagem do caso ao advogado: ele aceita, devolve pedindo o que falta ou recusa com motivo.
 * Até aceitar, quem responde pelo caso continua o mesmo (ninguém fica sem responsável).
 * Sem resposta em 2 dias úteis, o dono do escritório é avisado. Nenhuma mensagem vai ao cliente.
 */
export const RESPONSE_BUSINESS_DAYS = 2;
const OPEN = ["PENDING", "RETURNED"];

const note = z.string().trim().max(4000);
export const sendIntakeSchema = z.object({
  lawyerId: z.uuid("Escolha o advogado."),
  told: note.min(3, "Escreva o que o cliente contou."),
  promised: note.default(""),
});
export type SendIntakeInput = z.input<typeof sendIntakeSchema>;

export function dueAfter(ymd: string, days = RESPONSE_BUSINESS_DAYS): string {
  let d = ymd;
  for (let left = days, i = 0; left > 0 && i < 60; i++) {
    d = addDays(d, 1);
    if (dayStatus(d, { applyRecess: false }).business) left--;
  }
  return d;
}

/** Quem pode receber um caso: membro ativo que consegue ver e editar processos. */
const lawyerWhere = (organizationId: string) => ({
  organizationId,
  status: "ACTIVE" as const,
  user: { disabledAt: null },
  role: { permissions: { hasEvery: ["cases:read", "cases:write"] } },
});

export async function listIntakeLawyers(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  const rows = await db.membership.findMany({ where: lawyerWhere(ctx.organizationId), select: { user: { select: { id: true, name: true } } }, orderBy: { user: { name: "asc" } } });
  return rows.map((r) => r.user).filter((u) => u.id !== ctx.userId);
}

export async function assertIntakeLawyer(ctx: TenantContext, lawyerId: string) {
  if (lawyerId === ctx.userId) throw new ValidationError("Escolha outra pessoa: o caso já é seu.", { lawyerId: ["Escolha outra pessoa."] });
  const m = await db.membership.findFirst({ where: { ...lawyerWhere(ctx.organizationId), userId: lawyerId }, select: { user: { select: { name: true } } } });
  if (!m) throw new ValidationError("Escolha um advogado ativo do escritório.", { lawyerId: ["Escolha um advogado ativo do escritório."] });
  return m.user.name;
}

const link = (caseId: string) => `/processos/${caseId}#passagem`;

export async function sendIntake(ctx: TenantContext, caseId: string, raw: SendIntakeInput, now = new Date()) {
  assertCan(ctx, "cases:write");
  const kase = await assertCaseVisible(ctx, caseId);
  const input = sendIntakeSchema.parse(raw);
  const lawyer = await assertIntakeLawyer(ctx, input.lawyerId);
  const dueOn = dueAfter(todayYmd(ctx.timezone, now));
  try {
    return await db.$transaction(async (tx) => {
      if (await tx.caseIntake.findFirst({ where: { organizationId: ctx.organizationId, caseId, status: { in: OPEN } }, select: { id: true } })) {
        throw new ConflictError("Este caso já está aguardando um advogado. Cancele a passagem atual antes.");
      }
      const member = await tx.caseMember.findUnique({ where: { caseId_userId: { caseId, userId: input.lawyerId } }, select: { id: true } });
      // entra na equipe para poder abrir o caso (mesmo sigiloso); só vira responsável se aceitar
      if (!member) await tx.caseMember.create({ data: { caseId, userId: input.lawyerId, organizationId: ctx.organizationId, role: "COLLABORATOR" } });
      const row = await tx.caseIntake.create({
        data: { organizationId: ctx.organizationId, caseId, lawyerId: input.lawyerId, sentById: ctx.userId, told: input.told, promised: input.promised || null, addedMember: !member, sentAt: now, dueOn: ymdToDate(dueOn) },
      });
      await logCaseEvent(tx, ctx, caseId, { kind: "INTAKE_SENT", title: `Caso enviado para ${lawyer} aceitar` });
      await audit({ action: "case.intake_send", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { intakeId: row.id, lawyerId: input.lawyerId }, meta: ctx.meta }, tx);
      await notify({ organizationId: ctx.organizationId, userId: input.lawyerId, kind: "case.intake", title: `Caso para você aceitar: ${kase.title}`, body: `Responda até ${formatYmd(dueOn)}: aceitar, pedir o que falta ou recusar.`, link: link(caseId), dedupeKey: `intake:${row.id}:sent` }, tx);
      return row;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Este caso já está aguardando um advogado.");
    throw err;
  }
}

async function loadIntake(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:read");
  const row = await db.caseIntake.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!row) throw new NotFoundError("Passagem não encontrada.");
  const kase = await assertCaseVisible(ctx, row.caseId);
  return { row, kase };
}

/** Muda a situação só se ninguém mudou antes (dois cliques, duas abas). */
async function move(tx: Tx, ctx: TenantContext, id: string, from: string[], data: Parameters<Tx["caseIntake"]["updateMany"]>[0]["data"]) {
  const r = await tx.caseIntake.updateMany({ where: { id, organizationId: ctx.organizationId, status: { in: from } }, data });
  if (!r.count) throw new ConflictError("A passagem mudou. Recarregue a página.");
}

const removeAdded = (tx: Tx, ctx: TenantContext, row: { caseId: string; lawyerId: string; addedMember: boolean }) =>
  row.addedMember ? tx.caseMember.deleteMany({ where: { organizationId: ctx.organizationId, caseId: row.caseId, userId: row.lawyerId, role: "COLLABORATOR" } }) : Promise.resolve();

export async function acceptIntake(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:write");
  const { row, kase } = await loadIntake(ctx, id);
  if (row.lawyerId !== ctx.userId) throw new ForbiddenError("Só quem recebeu o caso pode aceitar.");
  const me = (await userNames(ctx, [ctx.userId])).get(ctx.userId) ?? "O advogado";
  await db.$transaction(async (tx) => {
    await move(tx, ctx, id, ["PENDING"], { status: "ACCEPTED", decidedAt: new Date(), reason: null });
    await tx.caseMember.updateMany({ where: { caseId: row.caseId, organizationId: ctx.organizationId, role: "RESPONSIBLE", userId: { not: ctx.userId } }, data: { role: "COLLABORATOR" } });
    await tx.caseMember.upsert({ where: { caseId_userId: { caseId: row.caseId, userId: ctx.userId } }, create: { caseId: row.caseId, userId: ctx.userId, organizationId: ctx.organizationId, role: "RESPONSIBLE" }, update: { role: "RESPONSIBLE" } });
    await logCaseEvent(tx, ctx, row.caseId, { kind: "RESPONSIBLE_CHANGED", title: `${me} aceitou o caso` });
    await audit({ action: "case.intake_accept", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: row.caseId, metadata: { intakeId: id }, meta: ctx.meta }, tx);
    await notify({ organizationId: ctx.organizationId, userId: row.sentById, kind: "case.intake", title: `${me} aceitou o caso: ${kase.title}`, link: link(row.caseId), dedupeKey: `intake:${id}:accepted` }, tx);
  });
}

const reasonSchema = z.string().trim().min(3, "Escreva o motivo.").max(2000);

/** `missing`: volta para quem enviou completar. `refuse`: recusa de vez. */
export async function returnIntake(ctx: TenantContext, id: string, kind: "missing" | "refuse", rawReason: string) {
  assertCan(ctx, "cases:write");
  const { row, kase } = await loadIntake(ctx, id);
  if (row.lawyerId !== ctx.userId) throw new ForbiddenError("Só quem recebeu o caso pode devolver.");
  const reason = reasonSchema.parse(rawReason);
  const me = (await userNames(ctx, [ctx.userId])).get(ctx.userId) ?? "O advogado";
  const title = kind === "missing" ? `${me} pediu o que falta` : `${me} recusou o caso`;
  await db.$transaction(async (tx) => {
    await move(tx, ctx, id, ["PENDING"], { status: kind === "missing" ? "RETURNED" : "REFUSED", reason, decidedAt: new Date() });
    await logCaseEvent(tx, ctx, row.caseId, { kind: "INTAKE_RETURNED", title, description: reason });
    if (kind === "refuse") await removeAdded(tx, ctx, row);
    await audit({ action: kind === "missing" ? "case.intake_return" : "case.intake_refuse", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: row.caseId, metadata: { intakeId: id }, meta: ctx.meta }, tx);
    await notify({ organizationId: ctx.organizationId, userId: row.sentById, kind: "case.intake", title: `${title}: ${kase.title}`, body: reason, link: link(row.caseId), dedupeKey: `intake:${id}:${kind}:${Date.now()}` }, tx);
  });
}

/** Quem enviou completa o que faltava e o caso volta ao advogado, com novo prazo de resposta. */
export async function answerIntake(ctx: TenantContext, id: string, rawAnswer: string, now = new Date()) {
  assertCan(ctx, "cases:write");
  const { row, kase } = await loadIntake(ctx, id);
  const answer = z.string().trim().min(3, "Escreva o que foi completado.").max(2000).parse(rawAnswer);
  const dueOn = dueAfter(todayYmd(ctx.timezone, now));
  await db.$transaction(async (tx) => {
    await move(tx, ctx, id, ["RETURNED"], {
      status: "PENDING", sentAt: now, dueOn: ymdToDate(dueOn), escalatedAt: null, decidedAt: null, reason: null,
      told: `${row.told}\n\nPedido: ${row.reason ?? ""}\nResposta em ${formatYmd(todayYmd(ctx.timezone, now))}: ${answer}`,
    });
    await logCaseEvent(tx, ctx, row.caseId, { kind: "INTAKE_SENT", title: "Caso reenviado ao advogado com o que faltava", description: answer });
    await audit({ action: "case.intake_answer", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: row.caseId, metadata: { intakeId: id }, meta: ctx.meta }, tx);
    await notify({ organizationId: ctx.organizationId, userId: row.lawyerId, kind: "case.intake", title: `Completaram o que faltava: ${kase.title}`, body: `Responda até ${formatYmd(dueOn)}.`, link: link(row.caseId), dedupeKey: `intake:${id}:answer:${now.getTime()}` }, tx);
  });
}

export async function cancelIntake(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:write");
  const { row } = await loadIntake(ctx, id);
  if (row.sentById !== ctx.userId && !can(ctx, "organization:manage")) throw new ForbiddenError("Só quem enviou ou quem administra o escritório pode cancelar.");
  await db.$transaction(async (tx) => {
    await move(tx, ctx, id, OPEN, { status: "CANCELED", decidedAt: new Date() });
    await removeAdded(tx, ctx, row);
    await logCaseEvent(tx, ctx, row.caseId, { kind: "INTAKE_CANCELED", title: "Passagem do caso cancelada" });
    await audit({ action: "case.intake_cancel", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: row.caseId, metadata: { intakeId: id }, meta: ctx.meta }, tx);
  });
}

/** Passagens de um caso, da mais nova para a mais antiga. */
export async function caseIntakes(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const rows = await db.caseIntake.findMany({ where: { organizationId: ctx.organizationId, caseId }, orderBy: { createdAt: "desc" }, take: 20 });
  const names = await userNames(ctx, rows.flatMap((r) => [r.lawyerId, r.sentById]));
  return rows.map((r) => ({ ...r, lawyer: names.get(r.lawyerId) ?? "ex-membro", sentBy: names.get(r.sentById) ?? "ex-membro" }));
}

/** Fila: o que espera resposta minha, o que voltou para eu completar e o que enviei (quem administra vê tudo). */
export async function intakeQueue(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "cases:read");
  const all = can(ctx, "organization:manage");
  const rows = await db.caseIntake.findMany({
    where: { organizationId: ctx.organizationId, status: { in: OPEN }, ...(all ? {} : { OR: [{ lawyerId: ctx.userId }, { sentById: ctx.userId }] }) },
    orderBy: [{ dueOn: "asc" }, { createdAt: "asc" }],
    take: 500,
  });
  const cases = await db.case.findMany({ where: { AND: [{ id: { in: rows.map((r) => r.caseId) }, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true } });
  const titles = new Map(cases.map((c) => [c.id, c.title]));
  const names = await userNames(ctx, rows.flatMap((r) => [r.lawyerId, r.sentById]));
  const today = todayYmd(ctx.timezone, now);
  const items = rows.filter((r) => titles.has(r.caseId)).map((r) => ({
    id: r.id, caseId: r.caseId, caseTitle: titles.get(r.caseId)!, status: r.status, reason: r.reason, lawyerId: r.lawyerId, sentById: r.sentById,
    lawyer: names.get(r.lawyerId) ?? "ex-membro", sentBy: names.get(r.sentById) ?? "ex-membro", dueOn: dateToYmd(r.dueOn), late: r.status === "PENDING" && dateToYmd(r.dueOn) < today,
  }));
  return {
    toAccept: items.filter((i) => i.status === "PENDING" && i.lawyerId === ctx.userId),
    toComplete: items.filter((i) => i.status === "RETURNED" && i.sentById === ctx.userId),
    others: items.filter((i) => !(i.status === "PENDING" && i.lawyerId === ctx.userId) && !(i.status === "RETURNED" && i.sentById === ctx.userId)),
  };
}

/** Rotina agendada: avisa o dono sobre casos sem resposta depois do prazo. Um aviso por passagem. */
export async function runIntakeEscalations(now = new Date()) {
  const rows = await db.caseIntake.findMany({ where: { status: "PENDING", escalatedAt: null, dueOn: { lt: now } }, orderBy: { dueOn: "asc" }, take: 500 });
  let alerts = 0;
  for (const row of rows) {
    try {
      const org = await db.organization.findUnique({ where: { id: row.organizationId }, select: { timezone: true } });
      if (!org || dateToYmd(row.dueOn) >= todayYmd(org.timezone, now)) continue;
      const kase = await db.case.findFirst({ where: { id: row.caseId, organizationId: row.organizationId, deletedAt: null }, select: { title: true } });
      if (!kase) continue;
      const owners = await db.membership.findMany({ where: { organizationId: row.organizationId, status: "ACTIVE", role: { key: "OWNER" }, user: { disabledAt: null } }, select: { userId: true } });
      const lawyer = await db.user.findUnique({ where: { id: row.lawyerId }, select: { name: true } });
      await db.$transaction(async (tx) => {
        const claimed = await tx.caseIntake.updateMany({ where: { id: row.id, status: "PENDING", escalatedAt: null }, data: { escalatedAt: now } });
        if (!claimed.count) return;
        alerts += await notify(owners.map((o) => ({ organizationId: row.organizationId, userId: o.userId, kind: "case.intake_late", title: `Caso sem resposta: ${kase.title}`, body: `${lawyer?.name ?? "O advogado"} não respondeu até ${formatYmd(dateToYmd(row.dueOn))}.`, link: link(row.caseId), dedupeKey: `intake:${row.id}:late:${dateToYmd(row.dueOn)}` })), tx);
      });
    } catch (err) {
      logger.error("case_intake.escalation_failed", { intakeId: row.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { alerts };
}
