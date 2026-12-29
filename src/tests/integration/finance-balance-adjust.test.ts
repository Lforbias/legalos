import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import type { TenantContext } from "@/server/context";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { executeFinanceBalanceAdjust, previewFinanceBalanceAdjust } from "@/server/services/finance-balance-adjust.service";
import { createAccount, createEntry, getEntry, registerPayment } from "@/server/services/finance.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { META, addMember, makeOrgWithOwner, makeUser } from "./helpers";

const MONTH = "2026-11";
const CUTOFF = "2026-11-30";
const entry = (o: Partial<EntryInput> = {}): EntryInput => ({
  kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100,00", issueDate: "2026-11-01", dueDate: "2026-11-10",
  accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o,
});

describe("acerto financeiro do saldo do mês", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let reader: { ctx: TenantContext };
  let writer: { ctx: TenantContext };
  let manager: { ctx: TenantContext };
  let acc: { id: string };

  beforeAll(async () => {
    A = await makeOrgWithOwner("acerto-fin-A");
    lawyer = await addMember(A.org.id, "LAWYER", "acerto-fin-law");
    const readRole = await db.role.create({ data: { organizationId: A.org.id, key: "CUSTOM_FIN_READ", name: "Financeiro consulta", permissions: ["finance:read", "clients:read"], isSystem: false } as never });
    const writeRole = await db.role.create({ data: { organizationId: A.org.id, key: "CUSTOM_FIN_WRITE", name: "Financeiro lança", permissions: ["finance:read", "finance:write", "clients:read", "cases:read"], isSystem: false } as never });
    const readerUser = await makeUser("acerto-fin-read");
    const writerUser = await makeUser("acerto-fin-write");
    await db.membership.create({ data: { organizationId: A.org.id, userId: readerUser.id, roleId: readRole.id } });
    await db.membership.create({ data: { organizationId: A.org.id, userId: writerUser.id, roleId: writeRole.id } });
    const manageRole = await db.role.create({ data: { organizationId: A.org.id, key: "CUSTOM_FIN_MANAGE", name: "Financeiro administra", permissions: ["finance:read", "finance:write", "finance:manage", "clients:read", "cases:read"], isSystem: false } as never });
    const managerUser = await makeUser("acerto-fin-manage");
    await db.membership.create({ data: { organizationId: A.org.id, userId: managerUser.id, roleId: manageRole.id } });
    manager = { ctx: (await resolveTenantContext(managerUser.id, A.org.id, META)) as TenantContext };
    reader = { ctx: (await resolveTenantContext(readerUser.id, A.org.id, META)) as TenantContext };
    writer = { ctx: (await resolveTenantContext(writerUser.id, A.org.id, META)) as TenantContext };
    acc = await createAccount(A.ctx, { name: "Itaú acerto", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
  });

  it("recusa quem não vê o financeiro, quem só consulta ou só lança, e data futura", async () => {
    await expect(previewFinanceBalanceAdjust(lawyer.ctx, { accountId: acc.id, cutoffDate: CUTOFF })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(executeFinanceBalanceAdjust(lawyer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ForbiddenError);
    await previewFinanceBalanceAdjust(reader.ctx, { accountId: acc.id, cutoffDate: CUTOFF });
    await expect(executeFinanceBalanceAdjust(reader.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(executeFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(previewFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: "2099-01-01" })).rejects.toBeInstanceOf(ValidationError);
    await expect(executeFinanceBalanceAdjust(manager.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: false, entryIds: [] })).rejects.toBeInstanceOf(ValidationError);
  });

  it("exige administrar e lançar: quem só administra é recusado antes de qualquer gravação", async () => {
    const role = await db.role.create({ data: { organizationId: A.org.id, key: "CUSTOM_FIN_ONLY_MANAGE", name: "Só administra", permissions: ["finance:read", "finance:manage"], isSystem: false } as never });
    const user = await makeUser("acerto-fin-only-manage");
    await db.membership.create({ data: { organizationId: A.org.id, userId: user.id, roleId: role.id } });
    const only = (await resolveTenantContext(user.id, A.org.id, META)) as TenantContext;
    await expect(executeFinanceBalanceAdjust(only, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("quita vencido, concilia e lança o acerto pago e conciliado no saldo informado", async () => {
    const overdue = await createEntry(A.ctx, entry({ description: "Vencido a receber", amount: "200,00", dueDate: "2026-11-05", accountId: acc.id }));
    const payable = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", amount: "50,00", dueDate: "2026-11-10", accountId: acc.id }));
    const paidOpen = await createEntry(A.ctx, entry({ description: "Recebido sem conciliar", amount: "100,00", dueDate: "2026-11-20", accountId: acc.id }));
    await registerPayment(A.ctx, paidOpen.id, { amount: "100,00", paidOn: "2026-11-20", accountId: acc.id, method: "", note: "" });
    const later = await createEntry(A.ctx, entry({ description: "Dezembro em aberto", amount: "80,00", dueDate: "2026-12-05", accountId: acc.id }));

    const preview = await previewFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.300,00" });
    expect(preview.settleCount).toBe(2);
    expect(preview.rows.find((r) => r.id === overdue.id)?.statusLabel).toBe("Vencido");
    expect(preview.rows.some((r) => r.id === later.id)).toBe(false);
    expect(preview.estimatedClosingReal).toBe("1250.00");
    expect(preview.delta).toBe("50.00");

    expect(preview.baseClosingReal).toBe("1000.00");
    const effect = (id: string) => preview.rows.find((r) => r.id === id)?.realEffect;
    expect([effect(overdue.id), effect(payable.id), effect(paidOpen.id)]).toEqual(["200.00", "-50.00", "100.00"]);

    const result = await executeFinanceBalanceAdjust(manager.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.300,00", checked: true, entryIds: [overdue.id, payable.id, paidOpen.id] });
    expect(result.settled).toBe(2);
    expect(result.adjustmentKind).toBe("RECEIVABLE");
    expect(result.adjustmentAmount).toBe("50.00");
    expect(result.closingReal).toBe("1300.00");

    const overdueAfter = await getEntry(A.ctx, overdue.id);
    expect(overdueAfter.entry.status).toBe("PAID");
    expect(overdueAfter.entry.payments.every((p) => p.reconciledAt)).toBe(true);
    expect((await getEntry(A.ctx, payable.id)).entry.status).toBe("PAID");
    expect((await getEntry(A.ctx, paidOpen.id)).entry.payments.every((p) => p.reconciledAt)).toBe(true);
    expect((await getEntry(A.ctx, later.id)).entry.status).toBe("OPEN");

    const adjustment = await getEntry(A.ctx, result.adjustmentId!);
    expect(adjustment.entry.description).toBe("Acerto financeiro");
    expect(adjustment.entry.status).toBe("PAID");
    expect(adjustment.entry.payments[0]?.paidOn.toISOString().slice(0, 10)).toBe(CUTOFF);
    expect(adjustment.entry.payments[0]?.reconciledAt).toBeTruthy();

    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, true);
    expect(flow.closingReal).toBe("1300.00");
  });

  it("não lança acerto quando o saldo informado já coincide", async () => {
    const other = await createAccount(A.ctx, { name: "Caixa acerto", kind: "CASH", initialBalance: "200,00", openingDate: "2026-01-01" });
    const result = await executeFinanceBalanceAdjust(A.ctx, { accountId: other.id, cutoffDate: CUTOFF, informedBalance: "200,00", checked: true, entryIds: [] });
    expect(result.adjustmentId).toBeNull();
    expect(result.closingReal).toBe("200.00");
  });

  it("vencido de mês anterior escolhido entra no saldo real e não cria ajuste", async () => {
    const account = await createAccount(A.ctx, { name: "Vencido anterior", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
    const old = await createEntry(A.ctx, entry({ description: "Outubro vencido", amount: "500,00", issueDate: "2026-10-01", dueDate: "2026-10-10", accountId: account.id }));
    const preview = await previewFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "1.500,00" });
    expect(preview.baseClosingReal).toBe("1000.00");
    expect(preview.rows.find((r) => r.id === old.id)?.realEffect).toBe("500.00");
    expect(preview.delta).toBe("0.00");

    const result = await executeFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "1.500,00", checked: true, entryIds: [old.id] });
    expect(result.adjustmentId).toBeNull();
    expect(result.closingReal).toBe("1500.00");
  });

  it("só quita e concilia os escolhidos, na conta do acerto, sem sobrescrever conciliação", async () => {
    const account = await createAccount(A.ctx, { name: "Escolha", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
    const other = await createAccount(A.ctx, { name: "Outra conta", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const defaulter = await createEntry(A.ctx, entry({ description: "Cliente inadimplente", amount: "900,00", accountId: account.id }));
    const split = await createEntry(A.ctx, entry({ description: "Pago em duas contas", amount: "300,00", accountId: account.id }));
    const pay = (amount: string, accountId: string) => registerPayment(A.ctx, split.id, { amount, paidOn: "2026-11-12", accountId, method: "", note: "" });
    const already = await pay("100,00", account.id);
    const elsewhere = await pay("150,00", other.id);
    const stamp = new Date("2026-11-13T12:00:00Z");
    await db.financePayment.update({ where: { id: already.id }, data: { reconciledAt: stamp } });

    const result = await executeFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "1.150,00", checked: true, entryIds: [split.id, split.id] });
    expect(result).toMatchObject({ settled: 1, reconciled: 1, adjustmentId: null, closingReal: "1150.00" });

    const untouched = await getEntry(A.ctx, defaulter.id);
    expect(untouched.entry.status).toBe("OPEN");
    expect(untouched.entry.payments).toHaveLength(0);
    const payments = await db.financePayment.findMany({ where: { entryId: split.id } });
    expect(payments.find((p) => p.id === already.id)?.reconciledAt).toEqual(stamp);
    expect(payments.find((p) => p.id === elsewhere.id)?.reconciledAt).toBeNull();
  });

  it("recusa escolha que não é candidata ou já foi tratada, sem gravar nada", async () => {
    const account = await createAccount(A.ctx, { name: "Recusa", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const open = await createEntry(A.ctx, entry({ accountId: account.id }));
    const future = await createEntry(A.ctx, entry({ accountId: account.id, dueDate: "2026-12-10" }));
    const base = { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "100,00", checked: true };
    await expect(executeFinanceBalanceAdjust(A.ctx, { ...base, entryIds: [open.id, future.id] })).rejects.toBeInstanceOf(ValidationError);
    expect((await getEntry(A.ctx, open.id)).entry.status).toBe("OPEN");

    await executeFinanceBalanceAdjust(A.ctx, { ...base, entryIds: [open.id] });
    await expect(executeFinanceBalanceAdjust(A.ctx, { ...base, entryIds: [open.id] })).rejects.toBeInstanceOf(ValidationError);
  });

  it("dois acertos ao mesmo tempo não duplicam a baixa nem o ajuste", async () => {
    const account = await createAccount(A.ctx, { name: "Simultâneo", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const open = await createEntry(A.ctx, entry({ accountId: account.id }));
    const run = (entryIds: string[]) => executeFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "150,00", checked: true, entryIds });

    const chosen = await Promise.allSettled([run([open.id]), run([open.id])]);
    expect(chosen.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await Promise.all([run([]), run([])]);

    const payments = await db.financePayment.findMany({ where: { accountId: account.id, reversedAt: null } });
    expect(payments.map((p) => p.amount.toFixed(2)).sort()).toEqual(["100.00", "50.00"]);
  });

  it("recebido adiantado e sem conciliar pode ser escolhido, sem criar ajuste", async () => {
    const account = await createAccount(A.ctx, { name: "Adiantado", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const early = await createEntry(A.ctx, entry({ dueDate: "2026-12-15", accountId: account.id }));
    await registerPayment(A.ctx, early.id, { amount: "100,00", paidOn: "2026-11-12", accountId: account.id, method: "", note: "" });
    const preview = await previewFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "100,00" });
    expect(preview.rows.map((r) => [r.id, r.action, r.realEffect])).toEqual([[early.id, "reconcile", "100.00"]]);
    const result = await executeFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "100,00", checked: true, entryIds: [early.id] });
    expect(result).toMatchObject({ settled: 0, reconciled: 1, adjustmentId: null, closingReal: "100.00" });
  });

  it("não concilia baixa de mês fechado", async () => {
    const account = await createAccount(A.ctx, { name: "Fechado antes", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const e = await createEntry(A.ctx, entry({ issueDate: "2026-08-01", dueDate: "2026-08-10", accountId: account.id }));
    const p = await registerPayment(A.ctx, e.id, { amount: "100,00", paidOn: "2026-08-10", accountId: account.id, method: "", note: "" });
    await db.accountingPeriod.create({ data: { organizationId: A.org.id, month: "2026-08", status: "CLOSED" } });
    const preview = await previewFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF });
    expect(preview.rows.find((r) => r.id === e.id)?.action).toBe("done");
    await expect(executeFinanceBalanceAdjust(A.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "0,00", checked: true, entryIds: [e.id] })).rejects.toBeInstanceOf(ValidationError);
    expect((await db.financePayment.findUnique({ where: { id: p.id } }))?.reconciledAt).toBeNull();
  });

  it("recusa o acerto de quem não vê um movimento sigiloso já pago na conta", async () => {
    const account = await createAccount(A.ctx, { name: "Sigilo", kind: "CHECKING", initialBalance: "0,00", openingDate: "2026-01-01" });
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso do acerto", confidential: true } as never });
    const e = await createEntry(A.ctx, entry({ accountId: account.id, caseId: secret.id }));
    await registerPayment(A.ctx, e.id, { amount: "100,00", paidOn: "2026-11-12", accountId: account.id, method: "", note: "" });
    await expect(executeFinanceBalanceAdjust(manager.ctx, { accountId: account.id, cutoffDate: CUTOFF, informedBalance: "100,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ConflictError);
  });

  it("recusa mês fechado", async () => {
    await db.accountingPeriod.create({ data: { organizationId: A.org.id, month: MONTH, status: "CLOSED" } });
    await expect(executeFinanceBalanceAdjust(A.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.300,00", checked: true, entryIds: [] })).rejects.toBeInstanceOf(ConflictError);
  });
});
