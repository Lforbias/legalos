import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { todayYmd } from "@/lib/dates/ymd";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import type { TenantContext } from "@/server/context";
import { importStatementCsv, reconcileStatementLine } from "@/server/services/bank-reconciliation.service";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { changeCashflowPaymentStatus, changeCashflowReconcile } from "@/server/services/cashflow-status.service";
import { createAccount, createEntry, getEntry, registerPayment } from "@/server/services/finance.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { META, addMember, makeOrgWithOwner, makeUser } from "./helpers";

const MONTH = "2026-11";
const entry = (o: Partial<EntryInput> = {}): EntryInput => ({
  kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100,00", issueDate: "2026-11-01", dueDate: "2026-11-10",
  accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o,
});

describe("situação editável no fluxo de caixa", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let clerk: { ctx: TenantContext };
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  const prevFlag = process.env.LEGALOS_FIN_CONCILIACAO;

  beforeAll(async () => {
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    A = await makeOrgWithOwner("sit-A");
    lawyer = await addMember(A.org.id, "LAWYER", "sit-law");
    const role = await db.role.create({ data: { organizationId: A.org.id, key: "CUSTOM_CLERK_SIT", name: "Auxiliar financeiro", permissions: ["finance:read", "finance:write", "clients:read", "cases:read"], isSystem: false } as never });
    const u = await makeUser("sit-clerk");
    await db.membership.create({ data: { organizationId: A.org.id, userId: u.id, roleId: role.id } });
    clerk = { ctx: (await resolveTenantContext(u.id, A.org.id, META)) as TenantContext };
    acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
  });
  afterAll(() => { if (prevFlag === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO; else process.env.LEGALOS_FIN_CONCILIACAO = prevFlag; });

  it("baixa parcial, quita, concilia sem extrato e estorna só pelos destinos permitidos", async () => {
    // o atalho dá baixa com a data de hoje: o movimento aparece no mês da baixa, não no do vencimento
    const paidMonth = todayYmd(A.ctx.timezone).slice(0, 7);
    const e = await createEntry(A.ctx, entry({ description: "Parcela", accountId: acc.id }));
    await expect(changeCashflowReconcile(A.ctx, e.id, true)).rejects.toBeInstanceOf(ConflictError);
    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "PARTIAL", { amount: "100,00", accountId: acc.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "CANCELED", { reason: "x" })).rejects.toThrow();

    await changeCashflowPaymentStatus(A.ctx, e.id, "PARTIAL", { amount: "40,00", accountId: acc.id });
    let current = await getEntry(A.ctx, e.id);
    expect(current.entry.status).toBe("PARTIAL");
    expect(current.entry.paidAmount.toString()).toBe("40");

    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "CANCELED", { reason: "desistiu" })).rejects.toBeInstanceOf(ConflictError);
    await changeCashflowReconcile(A.ctx, e.id, true);
    let flow = await accountMonthCashflow(A.ctx, acc.id, paidMonth, false);
    expect(flow.rows.find((r) => r.id === e.id)?.reconciled).toBe(true);
    expect(flow.rows.find((r) => r.id === e.id)?.realAmount).toBe("40.00");
    expect(flow.rows.find((r) => r.id === e.id)?.paidAmount).toBe("40.00");
    expect(flow.rows.find((r) => r.id === e.id)?.status).toBe("PARTIAL");

    await changeCashflowPaymentStatus(A.ctx, e.id, "PAID", { accountId: acc.id });
    current = await getEntry(A.ctx, e.id);
    expect(current.entry.status).toBe("PAID");
    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "PARTIAL", { amount: "10,00", accountId: acc.id })).rejects.toBeInstanceOf(ConflictError);

    await changeCashflowReconcile(A.ctx, e.id, true);
    flow = await accountMonthCashflow(A.ctx, acc.id, paidMonth, false);
    expect(flow.rows.find((r) => r.id === e.id)?.realAmount).toBe("100.00");
    expect(flow.closingReal).toBe("1100.00");

    await changeCashflowReconcile(A.ctx, e.id, false);
    flow = await accountMonthCashflow(A.ctx, acc.id, paidMonth, false);
    expect(flow.rows.find((r) => r.id === e.id)?.reconciled).toBe(false);
    expect(flow.rows.find((r) => r.id === e.id)?.realAmount).toBe("0.00");

    await expect(changeCashflowPaymentStatus(clerk.ctx, e.id, "OPEN", { reason: "erro na baixa" })).rejects.toBeInstanceOf(ForbiddenError);
    await changeCashflowPaymentStatus(A.ctx, e.id, "OPEN", { reason: "erro na baixa" });
    current = await getEntry(A.ctx, e.id);
    expect(current.entry.status).toBe("OPEN");
    expect(current.entry.paidAmount.toString()).toBe("0");
  });

  it("cancela só em aberto sem baixa e recusa atalho de quem não pode lançar", async () => {
    const open = await createEntry(A.ctx, entry({ description: "Cancelável", accountId: acc.id, dueDate: "2026-11-12" }));
    await changeCashflowPaymentStatus(A.ctx, open.id, "CANCELED", { reason: "lançado em duplicidade" });
    expect((await getEntry(A.ctx, open.id)).entry.status).toBe("CANCELED");
    await expect(changeCashflowPaymentStatus(A.ctx, open.id, "OPEN", { reason: "voltar" })).rejects.toBeInstanceOf(ConflictError);

    const other = await createEntry(A.ctx, entry({ description: "Sem permissão", accountId: acc.id, dueDate: "2026-11-13" }));
    await expect(changeCashflowPaymentStatus(lawyer.ctx, other.id, "PAID", { accountId: acc.id })).rejects.toBeInstanceOf(ForbiddenError);
  });

  async function fromStatement(description: string, amount: string, lineAmount: string, day: string) {
    const e = await createEntry(A.ctx, entry({ description, amount, dueDate: `2026-11-${day}`, accountId: acc.id }));
    await importStatementCsv(A.ctx, {
      accountId: acc.id, fileName: `extrato-${day}.csv`, mapping: { date: "Data", description: "Histórico", amount: "Valor" },
      content: `Data;Histórico;Valor\n${day}/11/2026;PIX ${description};${lineAmount}`,
    });
    const line = await db.bankStatementLine.findFirstOrThrow({ where: { organizationId: A.org.id, description: `PIX ${description}` } });
    await reconcileStatementLine(A.ctx, line.importId, line.id, e.id);
    return { e, line };
  }
  const lineNow = (id: string) => db.bankStatementLine.findFirstOrThrow({ where: { id } });

  it("baixa do extrato não se desconcilia sem estorno; o estorno devolve a linha e limpa a conciliação", async () => {
    const { e, line } = await fromStatement("Do extrato", "80,00", "80,00", "18");
    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === e.id)?.reconciled).toBe(true);

    await expect(changeCashflowReconcile(A.ctx, e.id, false)).rejects.toThrow(/extrato bancário/);
    expect((await lineNow(line.id)).status).toBe("MATCHED");

    await db.financePayment.updateMany({ where: { entryId: e.id }, data: { reconciledAt: new Date() } });
    await changeCashflowPaymentStatus(A.ctx, e.id, "OPEN", { reason: "linha errada" });
    const after = await lineNow(line.id);
    expect(after.status).toBe("PENDING");
    expect(after.paymentId).toBeNull();
    const payment = await db.financePayment.findFirstOrThrow({ where: { entryId: e.id } });
    expect(payment.reversedAt).not.toBeNull();
    expect(payment.reconciledAt).toBeNull();
  });

  it("com baixa do extrato e baixa manual, concilia e desconcilia só a manual", async () => {
    const { e, line } = await fromStatement("Misto", "100,00", "30,00", "19");
    await changeCashflowPaymentStatus(A.ctx, e.id, "PAID", { accountId: acc.id });
    await changeCashflowReconcile(A.ctx, e.id, true);
    await changeCashflowReconcile(A.ctx, e.id, false);
    expect((await lineNow(line.id)).status).toBe("MATCHED");
    expect(await db.financePayment.count({ where: { entryId: e.id, reconciledAt: { not: null } } })).toBe(0);
  });

  it("estorno de várias baixas é tudo ou nada", async () => {
    const { e, line } = await fromStatement("Atomico", "100,00", "40,00", "20");
    await changeCashflowPaymentStatus(A.ctx, e.id, "PAID", { accountId: acc.id });
    // saldo incoerente de propósito: o primeiro estorno passa e o segundo falha
    await db.financeEntry.update({ where: { id: e.id }, data: { paidAmount: "60.00", status: "PARTIAL" } });

    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "OPEN", { reason: "erro na baixa" })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.financePayment.count({ where: { entryId: e.id, reversedAt: null } })).toBe(2);
    expect((await lineNow(line.id)).status).toBe("MATCHED");
    expect((await getEntry(A.ctx, e.id)).entry.paidAmount.toString()).toBe("60");
  });

  it("não concilia nem desconcilia baixa de mês fechado", async () => {
    const e = await createEntry(A.ctx, entry({ description: "Mês fechado", accountId: acc.id, dueDate: "2026-11-25" }));
    await registerPayment(A.ctx, e.id, { amount: "100,00", paidOn: "2026-09-15", accountId: acc.id, method: "", note: "" });
    const period = await db.accountingPeriod.create({ data: { organizationId: A.org.id, month: "2026-09", status: "CLOSED" } });
    await expect(changeCashflowReconcile(A.ctx, e.id, true)).rejects.toThrow(/09\/2026 está fechado/);

    await db.accountingPeriod.delete({ where: { id: period.id } });
    await changeCashflowReconcile(A.ctx, e.id, true);
    await db.accountingPeriod.create({ data: { organizationId: A.org.id, month: "2026-09", status: "CLOSED" } });
    await expect(changeCashflowReconcile(A.ctx, e.id, false)).rejects.toThrow(/09\/2026 está fechado/);
    const payment = await db.financePayment.findFirstOrThrow({ where: { entryId: e.id } });
    expect(payment.reconciledAt).not.toBeNull();
  });
});
