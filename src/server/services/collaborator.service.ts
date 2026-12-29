import { db } from "@/lib/db/client";
import { dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { monthRange } from "@/lib/finance/account-cashflow";
import { EMPLOYMENT_TYPES, type EmploymentType } from "@/lib/finance/collaborator";
import { centsOf } from "@/lib/finance/chart";
import { addMonthsClamped, fromCents } from "@/lib/finance/money";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";

export async function setEmploymentType(ctx: TenantContext, membershipId: string, type: string) {
  assertCan(ctx, "members:manage");
  if (type && !(EMPLOYMENT_TYPES as readonly string[]).includes(type)) throw new ValidationError("Vínculo inválido.");
  const res = await db.membership.updateMany({ where: { id: membershipId, organizationId: ctx.organizationId }, data: { employmentType: type || null } });
  if (res.count === 0) throw new NotFoundError("Pessoa não encontrada.");
  await audit({ action: "member.employment_type", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "membership", resourceId: membershipId, metadata: { type: type || null }, meta: ctx.meta });
}

/** Quem pode ser escolhido num lançamento: colaboradores ativos, mais quem já está no lançamento. */
export async function listCollaborators(ctx: TenantContext, currentUserId?: string | null) {
  assertCan(ctx, "finance:read");
  const rows = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, OR: [{ status: "ACTIVE", employmentType: { not: null } }, ...(currentUserId ? [{ userId: currentUserId }] : [])] },
    select: { userId: true, employmentType: true, user: { select: { name: true } } },
    orderBy: { user: { name: "asc" } },
  });
  return rows.map((r) => ({ id: r.userId, name: r.employmentType ? `${r.user.name} (${r.employmentType === "SOCIO" ? "Sócio" : r.employmentType})` : r.user.name }));
}

const ROW = { id: true, kind: true, description: true, amount: true, paidAmount: true, status: true, dueDate: true } as const;

/**
 * O que é da própria pessoa. Não exige acesso ao Financeiro: o filtro é SEMPRE o usuário da sessão, e nada de conta,
 * saldo, cliente ou observação sai daqui. "A receber" é do ponto de vista do colaborador (o escritório paga).
 */
export async function myFinance(ctx: TenantContext, month: string) {
  const range = monthRange(month);
  if (!range) throw new ValidationError("Mês inválido.");
  const mine = { organizationId: ctx.organizationId, memberUserId: ctx.userId, status: { not: "CANCELED" as const } };
  const today = todayYmd(ctx.timezone);
  const from = ymdToDate(range.from);
  const ahead = `${today.slice(0, 7)}-01`;
  const [inMonth, earlier, future] = await Promise.all([
    db.financeEntry.findMany({ where: { ...mine, dueDate: { gte: from, lt: ymdToDate(range.to) } }, select: ROW, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }] }),
    db.financeEntry.findMany({ where: { ...mine, dueDate: { lt: from }, status: { in: ["OPEN", "PARTIAL"] } }, select: ROW, orderBy: { dueDate: "asc" } }),
    db.financeEntry.findMany({ where: { ...mine, dueDate: { gte: ymdToDate(ahead), lt: ymdToDate(addMonthsClamped(ahead, 6)) } }, select: ROW }),
  ]);
  const view = (e: (typeof inMonth)[number]) => {
    const amount = centsOf(e.amount);
    const paid = centsOf(e.paidAmount);
    return { id: e.id, incoming: e.kind === "PAYABLE", description: e.description, dueDate: dateToYmd(e.dueDate), status: e.status, amount: fromCents(amount), paid: fromCents(paid), open: fromCents(amount - paid) };
  };
  const sign = (kind: string, v: bigint) => (kind === "PAYABLE" ? v : -v);
  const projection = Array.from({ length: 6 }, (_, i) => {
    const key = addMonthsClamped(ahead, i).slice(0, 7);
    const total = future.filter((e) => dateToYmd(e.dueDate).startsWith(key)).reduce((s, e) => s + sign(e.kind, centsOf(e.amount)), 0n);
    return { month: key, total: fromCents(total) };
  });
  const sum = (pick: (e: (typeof inMonth)[number]) => bigint) => fromCents(inMonth.reduce((s, e) => s + sign(e.kind, pick(e)), 0n));
  return {
    month,
    rows: inMonth.map(view),
    overdue: earlier.map(view),
    expected: sum((e) => centsOf(e.amount)),
    settled: sum((e) => centsOf(e.paidAmount)),
    pending: sum((e) => centsOf(e.amount) - centsOf(e.paidAmount)),
    projection,
  };
}

export type { EmploymentType };
