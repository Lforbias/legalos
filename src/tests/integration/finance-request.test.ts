import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { todayYmd } from "@/lib/dates/ymd";
import { actOnFinanceRequest, createFinanceRequest, getFinanceRequest, launchFinanceRequest, listFinanceRequests, type RequestInput } from "@/server/services/finance-request.service";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("solicitações financeiras", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let caseId: string;
  let secretId: string;
  let clientId: string;
  let today: string;
  const input = (o: Partial<RequestInput> = {}): RequestInput => ({ clientId: "", caseId, feeContractId: "", title: "Honorários", conditions: "Entrada e mais cinco parcelas.", urgent: false, dueOn: "", amount: "1.100,00", downPayment: "100,00", installments: "5", firstDue: today, commissionUserId: "", commissionPercent: "", ...o });

  beforeAll(async () => {
    A = await makeOrgWithOwner("solic-a");
    B = await makeOrgWithOwner("solic-b");
    lawyer = await addMember(A.org.id, "LAWYER", "solic-adv");
    today = todayYmd(A.ctx.timezone);
    clientId = (await db.client.create({ data: { organizationId: A.org.id, name: "Cliente Teste", type: "PERSON" } })).id;
    const make = async (title: string, confidential: boolean) => {
      const c = await db.case.create({ data: { organizationId: A.org.id, title, confidential } });
      await db.caseParty.create({ data: { organizationId: A.org.id, caseId: c.id, clientId, name: "Cliente Teste", role: "PLAINTIFF", isOurClient: true } });
      return c.id;
    };
    caseId = await make("Processo", false);
    secretId = await make("Sigiloso", true);
  });

  it("advogado pede pelo processo, vê só os seus e não executa", async () => {
    const { id } = await createFinanceRequest(lawyer.ctx, input());
    expect((await listFinanceRequests(lawyer.ctx)).map((r) => r.id)).toEqual([id]);
    await expect(actOnFinanceRequest(lawyer.ctx, id, "done", "feito por mim")).rejects.toThrow(ForbiddenError);
    await expect(createFinanceRequest(lawyer.ctx, input({ caseId: "" }))).rejects.toThrow(ValidationError);
    await expect(createFinanceRequest(lawyer.ctx, input({ caseId: secretId }))).rejects.toThrow(NotFoundError);
    const mine = await createFinanceRequest(A.ctx, input({ title: "Do dono" }));
    await expect(getFinanceRequest(lawyer.ctx, mine.id)).rejects.toThrow(NotFoundError);
    await expect(getFinanceRequest(B.ctx, id)).rejects.toThrow(NotFoundError);
  });

  it("lança entrada e parcelas uma única vez, e devolver e responder funcionam", async () => {
    const { id } = await createFinanceRequest(lawyer.ctx, input());
    await expect(actOnFinanceRequest(A.ctx, id, "done", "")).rejects.toThrow(ValidationError);
    await actOnFinanceRequest(A.ctx, id, "return", "Qual o dia?");
    await actOnFinanceRequest(lawyer.ctx, id, "reply", "Dia 10");
    const launch = { total: "1.100,00", downPayment: "100,00", downDue: today, installments: "5", firstDue: today, accountId: "" };
    const results = await Promise.allSettled([launchFinanceRequest(A.ctx, id, launch), launchFinanceRequest(A.ctx, id, launch)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const detail = await getFinanceRequest(A.ctx, id);
    expect(detail.linked.map((e) => e.amount).sort()).toEqual(["100.00", "200.00", "200.00", "200.00", "200.00", "200.00"]);
    await actOnFinanceRequest(A.ctx, id, "done", "");
    expect((await getFinanceRequest(lawyer.ctx, id)).status).toBe("DONE");
    expect((await getFinanceRequest(lawyer.ctx, id)).linked[0]!.amount).toBeNull();
    expect(await db.notification.count({ where: { userId: lawyer.ctx.userId, link: `/financeiro/solicitacoes/${id}` } })).toBeGreaterThan(0);
  });
});
