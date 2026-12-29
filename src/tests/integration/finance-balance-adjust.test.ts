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
    reader = { ctx: (await resolveTenantContext(readerUser.id, A.org.id, META)) as TenantContext };
    writer = { ctx: (await resolveTenantContext(writerUser.id, A.org.id, META)) as TenantContext };
    acc = await createAccount(A.ctx, { name: "Itaú acerto", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
  });

  it("recusa quem não vê o financeiro, quem só consulta e data futura", async () => {
    await expect(previewFinanceBalanceAdjust(lawyer.ctx, { accountId: acc.id, cutoffDate: CUTOFF })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(executeFinanceBalanceAdjust(lawyer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true })).rejects.toBeInstanceOf(ForbiddenError);
    await previewFinanceBalanceAdjust(reader.ctx, { accountId: acc.id, cutoffDate: CUTOFF });
    await expect(executeFinanceBalanceAdjust(reader.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(previewFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: "2099-01-01" })).rejects.toBeInstanceOf(ValidationError);
    await expect(executeFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.000,00", checked: false })).rejects.toBeInstanceOf(ValidationError);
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

    const result = await executeFinanceBalanceAdjust(writer.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.300,00", checked: true });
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
    const result = await executeFinanceBalanceAdjust(A.ctx, { accountId: other.id, cutoffDate: CUTOFF, informedBalance: "200,00", checked: true });
    expect(result.adjustmentId).toBeNull();
    expect(result.closingReal).toBe("200.00");
  });

  it("recusa mês fechado", async () => {
    await db.accountingPeriod.create({ data: { organizationId: A.org.id, month: MONTH, status: "CLOSED" } });
    await expect(executeFinanceBalanceAdjust(A.ctx, { accountId: acc.id, cutoffDate: CUTOFF, informedBalance: "1.300,00", checked: true })).rejects.toBeInstanceOf(ConflictError);
  });
});
