import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError } from "@/lib/permissions/check";
import { todayYmd } from "@/lib/dates/ymd";
import { commissionDueDate } from "@/lib/finance/commission";
import type { EntryInput } from "@/modules/finance/schemas";
import { saveCommissionSettings, setEntryCommission, type CommissionSettingsInput } from "@/server/services/commission.service";
import { createAccount, createEntry, registerPayment, reversePayment } from "@/server/services/finance.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("comissão automática", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  let today: string;
  const rules = (o: Partial<CommissionSettingsInput> = {}): CommissionSettingsInput => ({ enabled: true, base: "RECEIPT", dueRule: "NEXT_MONTH", dueDay: 5, defaultPercent: "10", useCaseResponsible: false, people: [], ...o });
  const fee = () => createEntry(A.ctx, { kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "1.000,00", issueDate: today, dueDate: today, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1" } satisfies EntryInput);
  const pay = (id: string, amount: string) => registerPayment(A.ctx, id, { amount, paidOn: today, accountId: acc.id, method: "", note: "" });
  const live = (id: string) => db.financeEntry.findMany({ where: { commissionSourceId: id, status: { not: "CANCELED" } }, orderBy: { amount: "asc" } });

  beforeAll(async () => {
    A = await makeOrgWithOwner("comissao");
    ana = await addMember(A.org.id, "ASSISTANT", "com-ana");
    acc = await createAccount(A.ctx, { name: "Caixa", kind: "CASH", initialBalance: "", openingDate: "" });
    today = todayYmd(A.ctx.timezone);
  });

  it("desligada não gera nada", async () => {
    const { id } = await fee();
    await setEntryCommission(A.ctx, id, [{ userId: ana.ctx.userId, percent: "" }], false);
    await pay(id, "100,00");
    expect(await live(id)).toEqual([]);
  });

  it("gera por recebimento e o estorno desfaz", async () => {
    await saveCommissionSettings(A.ctx, rules());
    const { id } = await fee();
    await setEntryCommission(A.ctx, id, [{ userId: ana.ctx.userId, percent: "" }], false);
    const first = await pay(id, "400,00");
    await pay(id, "600,00");
    const rows = await live(id);
    expect(rows.map((r) => [r.amount.toFixed(2), r.memberUserId])).toEqual([["40.00", ana.ctx.userId], ["60.00", ana.ctx.userId]]);
    expect(rows[0]!.dueDate.toISOString().slice(0, 10)).toBe(commissionDueDate(today, "NEXT_MONTH", 5));
    await reversePayment(A.ctx, first.id, "engano");
    expect((await live(id)).map((r) => r.amount.toFixed(2))).toEqual(["60.00"]);
  });

  it("só na quitação, com percentual do lançamento; comissão já paga não é cancelada", async () => {
    await saveCommissionSettings(A.ctx, rules({ base: "FULL", dueRule: "SAME_DAY" }));
    const { id } = await fee();
    await setEntryCommission(A.ctx, id, [{ userId: ana.ctx.userId, percent: "7,5" }], false);
    await pay(id, "400,00");
    expect(await live(id)).toEqual([]);
    const last = await pay(id, "600,00");
    const [c] = await live(id);
    expect(c!.amount.toFixed(2)).toBe("75.00");
    await pay(c!.id, "75,00");
    await reversePayment(A.ctx, last.id, "engano");
    expect((await live(id)).length).toBe(1);
  });

  it("sem administrar o financeiro não define comissão", async () => {
    const { id } = await fee();
    await expect(setEntryCommission(ana.ctx, id, [{ userId: ana.ctx.userId, percent: "100" }], false)).rejects.toThrow(ForbiddenError);
    await expect(saveCommissionSettings(ana.ctx, rules())).rejects.toThrow(ForbiddenError);
  });
});
