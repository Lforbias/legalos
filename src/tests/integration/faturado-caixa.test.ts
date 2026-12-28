import { describe, expect, it } from "vitest";
import { todayYmd } from "@/lib/dates/ymd";
import { cashLeft } from "@/lib/finance/money";
import { assistantOverview } from "@/server/services/bpo.service";
import { listToBill } from "@/server/services/fee-invoice.service";
import { createClient } from "@/server/services/client.service";
import { createAccount, createEntry, financeSummary, registerPayment } from "@/server/services/finance.service";
import { makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const entry = (o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorário", amount: "100,00", issueDate: TODAY, dueDate: TODAY, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });

describe("Faturado no mês × sobrou no caixa", () => {
  it("o lançado entra no faturado; o caixa só conta baixas", async () => {
    const A = await makeOrgWithOwner("faturado-caixa");
    const client = await createClient(A.ctx, { type: "PERSON", status: "ACTIVE", name: "Cliente Caixa", tradeName: "", document: "529.982.247-25", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
    const acc = await createAccount(A.ctx, { name: "Banco", kind: "CHECKING", initialBalance: "0,00", openingDate: TODAY });
    const fee = await createEntry(A.ctx, entry({ clientId: client.id, amount: "1.000,00" }));
    const cost = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Custas", amount: "150,00" }));
    await registerPayment(A.ctx, cost.id, { accountId: acc.id, amount: "150,00", paidOn: TODAY, method: "PIX", note: "" });

    expect((await assistantOverview(A.ctx)).monthRevenue).toBe("1000.00");
    let s = await financeSummary(A.ctx);
    expect(cashLeft(s.receivedThisMonth, s.paidThisMonth)).toBe("-150.00");
    expect((await listToBill(A.ctx))[0]!.items[0]).toMatchObject({ status: "OPEN" });

    await registerPayment(A.ctx, fee.id, { accountId: acc.id, amount: "400,00", paidOn: TODAY, method: "PIX", note: "" });
    s = await financeSummary(A.ctx);
    expect(cashLeft(s.receivedThisMonth, s.paidThisMonth)).toBe("250.00");
  });
});
