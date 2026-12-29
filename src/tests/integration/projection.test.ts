import { beforeAll, describe, expect, it } from "vitest";
import { todayYmd } from "@/lib/dates/ymd";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import { cancelEntry, createAccount, createEntry, registerPayment } from "@/server/services/finance.service";
import { projectedPayablesReceivables } from "@/server/services/finance-report.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const entry = (o: Partial<EntryInput> = {}): EntryInput => ({
  kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100,00", issueDate: TODAY, dueDate: "2027-01-10",
  accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o,
});

describe("projeção de contas a pagar e a receber", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc1: { id: string };
  let acc2: { id: string };
  let accB: { id: string };

  beforeAll(async () => {
    A = await makeOrgWithOwner("proj-A");
    B = await makeOrgWithOwner("proj-B");
    lawyer = await addMember(A.org.id, "LAWYER", "proj-law");
    acc1 = await createAccount(A.ctx, { name: "Banco A", kind: "CHECKING", initialBalance: "", openingDate: "" });
    acc2 = await createAccount(A.ctx, { name: "Caixa A", kind: "CASH", initialBalance: "", openingDate: "" });
    accB = await createAccount(B.ctx, { name: "Banco B", kind: "CHECKING", initialBalance: "", openingDate: "" });
  });

  it("soma o saldo em aberto e parcial, ignora pago e cancelado, filtra conta e isola o escritório", async () => {
    await createEntry(A.ctx, entry({ description: "Aberto banco", amount: "200,00", dueDate: "2027-01-10", accountId: acc1.id }));
    const partial = await createEntry(A.ctx, entry({ description: "Parcial caixa", amount: "150,00", dueDate: "2027-01-20", accountId: acc2.id }));
    await registerPayment(A.ctx, partial.id, { amount: "50,00", paidOn: TODAY, accountId: acc2.id, method: "PIX", note: "" });
    const paid = await createEntry(A.ctx, entry({ description: "Já recebido", amount: "90,00", dueDate: "2027-01-12", accountId: acc1.id }));
    await registerPayment(A.ctx, paid.id, { amount: "90,00", paidOn: TODAY, accountId: acc1.id, method: "PIX", note: "" });
    const canceled = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Cancelado", amount: "40,00", dueDate: "2027-01-18", accountId: acc1.id }));
    await cancelEntry(A.ctx, canceled.id, "teste de projeção");
    await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", amount: "80,00", dueDate: "2027-02-05", accountId: acc1.id }));
    await createEntry(A.ctx, entry({ description: "Sem conta", amount: "30,00", dueDate: "2027-02-08" }));
    await createEntry(A.ctx, entry({ description: "Fora do período", amount: "999,00", dueDate: "2027-04-01", accountId: acc1.id }));
    await createEntry(B.ctx, entry({ description: "Outro escritório", amount: "500,00", dueDate: "2027-01-10" }));

    const all = await projectedPayablesReceivables(A.ctx, { from: "2027-01-01", to: "2027-02-28", group: "mes" });
    expect(all.points.map((p) => [p.key, p.receivable, p.payable])).toEqual([
      ["2027-01", "300.00", "0.00"],
      ["2027-02", "30.00", "80.00"],
    ]);
    expect(all.receivableTotal).toBe("330.00");
    expect(all.payableTotal).toBe("80.00");
    expect(all.difference).toBe("250.00");

    const bank = await projectedPayablesReceivables(A.ctx, { from: "2027-01-01", to: "2027-02-28", group: "mes", accountId: acc1.id });
    expect(bank.points.map((p) => [p.key, p.receivable, p.payable])).toEqual([
      ["2027-01", "200.00", "0.00"],
      ["2027-02", "0.00", "80.00"],
    ]);

    const days = await projectedPayablesReceivables(A.ctx, { from: "2027-01-10", to: "2027-01-12", group: "dia" });
    expect(days.points.map((p) => [p.key, p.receivable, p.payable])).toEqual([
      ["2027-01-10", "200.00", "0.00"],
      ["2027-01-11", "0.00", "0.00"],
      ["2027-01-12", "0.00", "0.00"],
    ]);

    const other = await projectedPayablesReceivables(B.ctx, { from: "2027-01-01", to: "2027-02-28", group: "mes" });
    expect(other.receivableTotal).toBe("500.00");
    expect(other.payableTotal).toBe("0.00");

    await expect(projectedPayablesReceivables(lawyer.ctx, { from: "2027-01-01", to: "2027-02-28", group: "mes" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(projectedPayablesReceivables(A.ctx, { from: "2027-02-28", to: "2027-01-01", group: "mes" })).rejects.toBeInstanceOf(ValidationError);
    await expect(projectedPayablesReceivables(A.ctx, { from: "2026-01-01", to: "2027-01-02", group: "dia" })).rejects.toBeInstanceOf(ValidationError);
    await expect(projectedPayablesReceivables(A.ctx, { from: "2027-01-01", to: "2027-02-28", group: "mes", accountId: accB.id })).rejects.toBeInstanceOf(NotFoundError);
  });
});
