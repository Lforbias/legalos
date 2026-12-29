import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { parsePercent } from "@/lib/finance/commission";
import { centsOf } from "@/lib/finance/chart";
import { fromCents } from "@/lib/finance/money";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseMoneyBR } from "@/lib/validation/money";
import { can, assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible, caseVisibility, hiddenCaseIds } from "./case.service";
import { setEntryCommission } from "./commission.service";
import { createEntry } from "./finance.service";
import { notify } from "./notification.service";

type ThreadItem = { at: string; userId: string; kind: "comment" | "return" | "reply" | "done" | "cancel"; text: string };
const OPEN = ["PENDING", "RETURNED"];

export type RequestInput = {
  clientId: string; caseId: string; feeContractId: string; title: string; conditions: string; urgent: boolean; dueOn: string;
  amount: string; downPayment: string; installments: string; firstDue: string; commissionUserId: string; commissionPercent: string;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string, field: string) => {
  if (!v) return null;
  if (!YMD.test(v)) throw new ValidationError("Data inválida.", { [field]: ["Data inválida."] });
  return ymdToDate(v);
};
const moneyOrNull = (v: string, field: string) => {
  if (!v.trim()) return null;
  const parsed = parseMoneyBR(v);
  if (parsed === null || parsed.startsWith("-")) throw new ValidationError("Valor inválido.", { [field]: ["Valor inválido."] });
  return parsed;
};

export const canExecuteRequests = (ctx: TenantContext) => can(ctx, "finance:write");
export const canRequest = (ctx: TenantContext) => can(ctx, "finance:write") || can(ctx, "cases:write");

/** Quem vê o financeiro vê a fila (menos processos sigilosos fora do seu acesso); os demais, só o que pediram. */
async function scope(ctx: TenantContext) {
  if (!can(ctx, "finance:read")) return { organizationId: ctx.organizationId, requestedById: ctx.userId };
  const hidden = await hiddenCaseIds(ctx);
  return { organizationId: ctx.organizationId, ...(hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }, { requestedById: ctx.userId }] } : {}) };
}

async function find(ctx: TenantContext, id: string) {
  const r = await db.financeRequest.findFirst({ where: { AND: [await scope(ctx), { id }] } });
  if (!r) throw new NotFoundError("Solicitação não encontrada.");
  return r;
}

async function names(ids: (string | null)[]) {
  const list = [...new Set(ids.filter(Boolean) as string[])];
  const users = list.length ? await db.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } }) : [];
  return new Map(users.map((u) => [u.id, u.name]));
}

async function executors(organizationId: string) {
  const rows = await db.membership.findMany({
    where: { organizationId, status: "ACTIVE", user: { disabledAt: null }, role: { OR: [{ key: { in: ["OWNER", "ADMIN", "FINANCE"] } }, { permissions: { has: "finance:write" } }] } },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

const tell = (ctx: TenantContext, userIds: string[], id: string, title: string, key: string, tx: Tx) =>
  notify(userIds.filter((u) => u !== ctx.userId).map((userId) => ({ organizationId: ctx.organizationId, userId, kind: "finance", title, link: `/financeiro/solicitacoes/${id}`, dedupeKey: `finreq:${id}:${key}:${userId}` })), tx);

export async function createFinanceRequest(ctx: TenantContext, input: RequestInput) {
  const writer = can(ctx, "finance:write");
  if (!canRequest(ctx)) throw new ForbiddenError();
  const title = input.title.trim().slice(0, 160);
  const conditions = input.conditions.trim();
  if (!title) throw new ValidationError("Informe um título.", { title: ["Informe um título."] });
  if (conditions.length < 10 || conditions.length > 4000) throw new ValidationError("Descreva o combinado (de 10 a 4.000 caracteres).", { conditions: ["Descreva o combinado (de 10 a 4.000 caracteres)."] });
  if (!writer && !input.caseId) throw new ValidationError("Peça a partir de um processo.", { caseId: ["Escolha o processo."] });
  if (input.caseId) await assertCaseVisible(ctx, input.caseId);
  let clientId = input.clientId;
  if (!clientId && input.caseId) {
    const party = await db.caseParty.findFirst({ where: { caseId: input.caseId, organizationId: ctx.organizationId, isOurClient: true, clientId: { not: null } }, select: { clientId: true } });
    clientId = party?.clientId ?? "";
  }
  if (!clientId || !(await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true } }))) throw new ValidationError("Escolha o cliente.", { clientId: ["Escolha o cliente."] });
  if (input.caseId && !(await db.caseParty.findFirst({ where: { caseId: input.caseId, organizationId: ctx.organizationId, clientId }, select: { id: true } }))) throw new ValidationError("Este cliente não faz parte do processo.", { clientId: ["Este cliente não faz parte do processo."] });
  if (input.feeContractId && !(await db.feeContract.findFirst({ where: { id: input.feeContractId, organizationId: ctx.organizationId, clientId }, select: { id: true } }))) throw new ValidationError("Contrato não encontrado para este cliente.");
  if (input.commissionUserId && !(await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: input.commissionUserId }, select: { id: true } }))) throw new ValidationError("Pessoa da comissão não encontrada.");
  const bps = parsePercent(input.commissionPercent);
  if (bps === undefined) throw new ValidationError("Percentual inválido.", { commissionPercent: ["Percentual inválido."] });
  const n = input.installments.trim() ? Number(input.installments) : null;
  if (n !== null && (!Number.isInteger(n) || n < 1 || n > 120)) throw new ValidationError("Parcelas de 1 a 120.", { installments: ["Parcelas de 1 a 120."] });
  return db.$transaction(async (tx) => {
    const r = await tx.financeRequest.create({
      data: {
        organizationId: ctx.organizationId, clientId, caseId: input.caseId || null, feeContractId: input.feeContractId || null, title, conditions,
        urgent: !!input.urgent, dueOn: day(input.dueOn, "dueOn"), amount: moneyOrNull(input.amount, "amount"), downPayment: moneyOrNull(input.downPayment, "downPayment"),
        installments: n, firstDue: day(input.firstDue, "firstDue"), commissionUserId: input.commissionUserId || null,
        commissionPercent: bps === null ? null : (bps / 100).toFixed(2), requestedById: ctx.userId,
      },
      select: { id: true },
    });
    await audit({ action: "finance.request_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_request", resourceId: r.id, meta: ctx.meta }, tx);
    await tell(ctx, await executors(ctx.organizationId), r.id, `${input.urgent ? "Urgente: " : ""}Nova solicitação financeira: ${title}`, "new", tx);
    return r;
  });
}

export async function listFinanceRequests(ctx: TenantContext, opts: { closed?: boolean } = {}) {
  const rows = await db.financeRequest.findMany({
    where: { AND: [await scope(ctx), { status: opts.closed ? { notIn: OPEN } : { in: OPEN } }] },
    orderBy: opts.closed ? [{ updatedAt: "desc" }] : [{ urgent: "desc" }, { dueOn: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
    take: 200,
  });
  const [who, clients] = await Promise.all([
    names(rows.map((r) => r.requestedById)),
    db.client.findMany({ where: { organizationId: ctx.organizationId, id: { in: rows.map((r) => r.clientId) } }, select: { id: true, name: true } }),
  ]);
  const client = new Map(clients.map((c) => [c.id, c.name]));
  const today = todayYmd(ctx.timezone);
  return rows.map((r) => ({
    id: r.id, title: r.title, status: r.status, urgent: r.urgent, createdAt: r.createdAt,
    dueOn: r.dueOn ? dateToYmd(r.dueOn) : null, late: !!r.dueOn && OPEN.includes(r.status) && dateToYmd(r.dueOn) < today,
    clientName: client.get(r.clientId) ?? "—", requestedBy: who.get(r.requestedById) ?? "—",
  }));
}

export async function countPendingRequests(ctx: TenantContext) {
  return db.financeRequest.count({ where: { AND: [await scope(ctx), { status: "PENDING" }] } });
}

export async function getFinanceRequest(ctx: TenantContext, id: string) {
  const r = await find(ctx, id);
  const thread = r.thread as unknown as ThreadItem[];
  const seesMoney = can(ctx, "finance:read");
  const [who, client, theCase, contract, linked, linkable, documents] = await Promise.all([
    names([r.requestedById, r.completedById, r.commissionUserId, ...thread.map((t) => t.userId)]),
    db.client.findFirst({ where: { id: r.clientId, organizationId: ctx.organizationId }, select: { id: true, name: true } }),
    r.caseId ? db.case.findFirst({ where: { AND: [{ id: r.caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true } }) : null,
    r.feeContractId ? db.feeContract.findFirst({ where: { id: r.feeContractId, organizationId: ctx.organizationId }, select: { title: true } }) : null,
    db.financeEntry.findMany({ where: { organizationId: ctx.organizationId, requestId: id }, select: { id: true, description: true, amount: true, dueDate: true, status: true }, orderBy: { dueDate: "asc" } }),
    canExecuteRequests(ctx) && OPEN.includes(r.status)
      ? db.financeEntry.findMany({ where: { organizationId: ctx.organizationId, clientId: r.clientId, kind: "RECEIVABLE", requestId: null, status: { not: "CANCELED" }, ...(await hiddenFilter(ctx)) }, select: { id: true, description: true, amount: true, dueDate: true }, orderBy: { createdAt: "desc" }, take: 30 })
      : [],
    can(ctx, "documents:read")
      ? db.document.findMany({ where: { organizationId: ctx.organizationId, deletedAt: null, OR: [{ clientId: r.clientId, caseId: null }, ...(r.caseId ? [{ caseId: r.caseId }] : [])] }, select: { id: true, name: true }, orderBy: { createdAt: "desc" }, take: 50 })
      : [],
  ]);
  const money = (v: { toFixed(n: number): string } | null) => (v ? v.toFixed(2) : null);
  return {
    id: r.id, title: r.title, conditions: r.conditions, status: r.status, urgent: r.urgent, createdAt: r.createdAt, completedAt: r.completedAt, completionNote: r.completionNote,
    dueOn: r.dueOn ? dateToYmd(r.dueOn) : null, firstDue: r.firstDue ? dateToYmd(r.firstDue) : null, installments: r.installments,
    amount: money(r.amount), downPayment: money(r.downPayment),
    commission: r.commissionUserId ? { userId: r.commissionUserId, name: who.get(r.commissionUserId) ?? "—", percent: r.commissionPercent ? String(Number(r.commissionPercent)).replace(".", ",") : "" } : null,
    client, case: theCase, contractTitle: contract?.title ?? null, requestedBy: who.get(r.requestedById) ?? "—", mine: r.requestedById === ctx.userId,
    completedBy: r.completedById ? (who.get(r.completedById) ?? "—") : null,
    thread: thread.map((t) => ({ ...t, name: who.get(t.userId) ?? "—" })),
    linked: linked.map((e) => ({ id: e.id, description: e.description, amount: seesMoney ? e.amount.toFixed(2) : null, dueDate: dateToYmd(e.dueDate), status: e.status })),
    linkable: linkable.map((e) => ({ id: e.id, label: `${e.description} · ${e.amount.toFixed(2).replace(".", ",")} · vence ${dateToYmd(e.dueDate).split("-").reverse().join("/")}` })),
    documents, documentId: r.documentId,
  };
}

async function hiddenFilter(ctx: TenantContext) {
  const hidden = await hiddenCaseIds(ctx);
  return hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};
}

/** Trava a linha para que duas pessoas não concluam nem lancem a mesma solicitação ao mesmo tempo. */
async function lock(tx: Tx, organizationId: string, id: string, allowed: string[]) {
  await tx.$executeRaw`SELECT id FROM finance_requests WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
  const r = await tx.financeRequest.findFirst({ where: { id, organizationId } });
  if (!r) throw new NotFoundError("Solicitação não encontrada.");
  if (!allowed.includes(r.status)) throw new ConflictError("Esta solicitação mudou de situação. Atualize a tela.");
  return r;
}

export type LaunchInput = { total: string; downPayment: string; downDue: string; installments: string; firstDue: string; accountId: string };

/** Lança o combinado: a entrada (se houver) e o restante parcelado, já ligados à solicitação. */
export async function launchFinanceRequest(ctx: TenantContext, id: string, input: LaunchInput) {
  assertCan(ctx, "finance:write");
  const request = await find(ctx, id);
  const total = centsOf(moneyOrNull(input.total, "total") ?? "0");
  const down = centsOf(moneyOrNull(input.downPayment, "downPayment") ?? "0");
  const n = Number(input.installments || "1");
  if (total <= 0n) throw new ValidationError("Informe o valor total.", { total: ["Informe o valor total."] });
  if (down > total) throw new ValidationError("A entrada não pode passar do total.", { downPayment: ["A entrada não pode passar do total."] });
  if (!Number.isInteger(n) || n < 1 || n > 120) throw new ValidationError("Parcelas de 1 a 120.", { installments: ["Parcelas de 1 a 120."] });
  const rest = total - down;
  const today = todayYmd(ctx.timezone);
  if (rest > 0n && !input.firstDue) throw new ValidationError("Informe o primeiro vencimento.", { firstDue: ["Informe o primeiro vencimento."] });
  const base = { kind: "RECEIVABLE" as const, type: "FEE" as const, issueDate: today, accountId: input.accountId, categoryId: "", costCenterId: "", clientId: request.clientId, caseId: request.caseId ?? "", counterparty: "", notes: "" };
  const ids = await db.$transaction(async (tx) => {
    await lock(tx, ctx.organizationId, id, OPEN);
    if (await tx.financeEntry.count({ where: { organizationId: ctx.organizationId, requestId: id, status: { not: "CANCELED" } } })) throw new ConflictError("Esta solicitação já tem lançamentos. Para lançar mais, use Novo lançamento e depois vincule aqui.");
    const out: string[] = [];
    if (down > 0n) out.push(...(await createEntry(ctx, { ...base, description: `${request.title} — entrada`.slice(0, 200), amount: fromCents(down).replace(".", ","), dueDate: input.downDue || today, installments: "1" }, tx)).ids);
    if (rest > 0n) out.push(...(await createEntry(ctx, { ...base, description: request.title, amount: fromCents(rest).replace(".", ","), dueDate: input.firstDue, installments: String(n) }, tx)).ids);
    await tx.financeEntry.updateMany({ where: { organizationId: ctx.organizationId, id: { in: out } }, data: { requestId: id } });
    await audit({ action: "finance.request_launch", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_request", resourceId: id, metadata: { entries: out.length, total: fromCents(total) }, meta: ctx.meta }, tx);
    return out;
  });
  // comissão pedida: só quem administra o financeiro grava; os demais recebem o aviso na tela
  let commissionPending = false;
  if (request.commissionUserId) {
    if (!can(ctx, "finance:manage")) commissionPending = true;
    else {
      const share = [{ userId: request.commissionUserId, percent: request.commissionPercent ? String(Number(request.commissionPercent)) : "" }];
      for (const entryId of ids) await setEntryCommission(ctx, entryId, share, false);
    }
  }
  return { count: ids.length, commissionPending };
}

export async function linkRequestEntry(ctx: TenantContext, id: string, entryId: string) {
  assertCan(ctx, "finance:write");
  const request = await find(ctx, id);
  await db.$transaction(async (tx) => {
    await lock(tx, ctx.organizationId, id, OPEN);
    const res = await tx.financeEntry.updateMany({ where: { id: entryId, organizationId: ctx.organizationId, clientId: request.clientId, kind: "RECEIVABLE", requestId: null, status: { not: "CANCELED" }, ...(await hiddenFilter(ctx)) }, data: { requestId: id } });
    if (!res.count) throw new NotFoundError("Lançamento deste cliente não encontrado.");
    await audit({ action: "finance.request_link", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_request", resourceId: id, metadata: { entryId }, meta: ctx.meta }, tx);
  });
}

export async function attachRequestDocument(ctx: TenantContext, id: string, documentId: string) {
  assertCan(ctx, "documents:read");
  const r = await find(ctx, id);
  if (!can(ctx, "finance:write") && r.requestedById !== ctx.userId) throw new ForbiddenError();
  if (documentId && !(await db.document.findFirst({ where: { id: documentId, organizationId: ctx.organizationId, deletedAt: null, OR: [{ clientId: r.clientId, caseId: null }, ...(r.caseId ? [{ caseId: r.caseId }] : [])] }, select: { id: true } }))) throw new NotFoundError("Documento não encontrado.");
  await db.financeRequest.update({ where: { id: r.id }, data: { documentId: documentId || null } });
}

export type RequestAction = "comment" | "return" | "reply" | "done" | "cancel";

/** Conversa e mudança de situação. Concluir sem lançamento ligado exige justificativa. */
export async function actOnFinanceRequest(ctx: TenantContext, id: string, action: RequestAction, rawText: string) {
  const seen = await find(ctx, id);
  const writer = can(ctx, "finance:write");
  const mine = seen.requestedById === ctx.userId;
  const allowed = { comment: writer || mine, return: writer, reply: mine || writer, done: writer, cancel: writer || mine }[action];
  if (!allowed) throw new ForbiddenError();
  const text = rawText.trim().slice(0, 1000);
  if ((action === "comment" || action === "return" || action === "reply" || action === "cancel") && !text) throw new ValidationError("Escreva a mensagem.", { text: ["Escreva a mensagem."] });
  await db.$transaction(async (tx) => {
    const from = { comment: [...OPEN, "DONE"], return: ["PENDING"], reply: ["RETURNED"], done: OPEN, cancel: OPEN }[action];
    const r = await lock(tx, ctx.organizationId, id, from);
    if (action === "done" && text.length < 5 && !(await tx.financeEntry.count({ where: { organizationId: ctx.organizationId, requestId: id, status: { not: "CANCELED" } } }))) {
      throw new ValidationError("Nada foi lançado por esta solicitação. Lance, vincule um lançamento ou explique por que vai concluir assim.", { text: ["Explique por que concluir sem lançamento."] });
    }
    const status = { comment: r.status, return: "RETURNED", reply: "PENDING", done: "DONE", cancel: "CANCELED" }[action];
    const item: ThreadItem = { at: new Date().toISOString(), userId: ctx.userId, kind: action, text };
    await tx.financeRequest.update({
      where: { id },
      data: { status, thread: [...(r.thread as unknown as ThreadItem[]), item], ...(action === "done" ? { completedAt: new Date(), completedById: ctx.userId, completionNote: text || null } : {}) },
    });
    await audit({ action: `finance.request_${action}`, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_request", resourceId: id, meta: ctx.meta }, tx);
    const title = { comment: "Novo comentário", return: "O Financeiro devolveu com dúvida", reply: "Dúvida respondida", done: "Solicitação concluída", cancel: "Solicitação cancelada" }[action];
    const to = ctx.userId === r.requestedById ? await executors(ctx.organizationId) : [r.requestedById];
    await tell(ctx, to, id, `${title}: ${r.title}`, `${action}:${item.at}`, tx);
  });
}
