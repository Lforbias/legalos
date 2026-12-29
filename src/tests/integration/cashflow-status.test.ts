import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import type { TenantContext } from "@/server/context";
import { importStatementCsv, reconcileStatementLine } from "@/server/services/bank-reconciliation.service";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { changeCashflowPaymentStatus, changeCashflowReconcile } from "@/server/services/cashflow-status.service";
import { createAccount, createEntry, getEntry } from "@/server/services/finance.service";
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
    let flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === e.id)?.reconciled).toBe(true);
    expect(flow.rows.find((r) => r.id === e.id)?.realAmount).toBe("40.00");
    expect(flow.rows.find((r) => r.id === e.id)?.paidAmount).toBe("40.00");
    expect(flow.rows.find((r) => r.id === e.id)?.status).toBe("PARTIAL");

    await changeCashflowPaymentStatus(A.ctx, e.id, "PAID", { accountId: acc.id });
    current = await getEntry(A.ctx, e.id);
    expect(current.entry.status).toBe("PAID");
    await expect(changeCashflowPaymentStatus(A.ctx, e.id, "PARTIAL", { amount: "10,00", accountId: acc.id })).rejects.toBeInstanceOf(ConflictError);

    await changeCashflowReconcile(A.ctx, e.id, true);
    flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === e.id)?.realAmount).toBe("100.00");
    expect(flow.closingReal).toBe("1100.00");

    await changeCashflowReconcile(A.ctx, e.id, false);
    flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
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

  it("desconciliar devolve a linha do extrato para pendente", async () => {
    const matched = await createEntry(A.ctx, entry({ description: "Do extrato", amount: "80,00", dueDate: "2026-11-18", accountId: acc.id }));
    await importStatementCsv(A.ctx, {
      accountId: acc.id, fileName: "extrato-sit.csv", mapping: { date: "Data", description: "Histórico", amount: "Valor" },
      content: "Data;Histórico;Valor\n18/11/2026;PIX SIT;80,00",
    });
    const line = await db.bankStatementLine.findFirstOrThrow({ where: { organizationId: A.org.id, description: "PIX SIT" } });
    await reconcileStatementLine(A.ctx, line.importId, line.id, matched.id);

    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === matched.id)?.reconciled).toBe(true);

    await changeCashflowReconcile(A.ctx, matched.id, false);
    const after = await db.bankStatementLine.findFirstOrThrow({ where: { id: line.id } });
    expect(after.status).toBe("PENDING");
    expect(after.paymentId).toBeNull();
    const payment = await db.financePayment.findFirstOrThrow({ where: { entryId: matched.id, reversedAt: null } });
    expect(payment.reconciledAt).toBeNull();
    expect((await accountMonthCashflow(A.ctx, acc.id, MONTH, false)).rows.find((r) => r.id === matched.id)?.reconciled).toBe(false);
  });
});
