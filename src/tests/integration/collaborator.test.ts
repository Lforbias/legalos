import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, ValidationError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import { myFinance, setEmploymentType, listCollaborators } from "@/server/services/collaborator.service";
import { createEntry, listEntries, updateEntry } from "@/server/services/finance.service";
import { todayYmd } from "@/lib/dates/ymd";
import { addMember, makeOrgWithOwner } from "./helpers";

describe("colaborador e Meu financeiro", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let bia: Awaited<ReturnType<typeof addMember>>;
  let today: string;
  const entry = (o: Partial<EntryInput>): EntryInput => ({
    kind: "PAYABLE", type: "EXPENSE", description: "Salário", amount: "100,00", issueDate: today, dueDate: today,
    accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "segredo", installments: "1", ...o,
  });

  beforeAll(async () => {
    A = await makeOrgWithOwner("colab-A");
    B = await makeOrgWithOwner("colab-B");
    ana = await addMember(A.org.id, "ASSISTANT", "colab-ana");
    bia = await addMember(A.org.id, "ASSISTANT", "colab-bia");
    today = todayYmd(A.ctx.timezone);
  });

  it("cada um vê só o seu, sem acesso ao Financeiro", async () => {
    await createEntry(A.ctx, entry({ memberUserId: ana.ctx.userId, amount: "3.000,00" }));
    await createEntry(A.ctx, entry({ memberUserId: bia.ctx.userId, description: "Salário Bia", amount: "2.000,00" }));
    await createEntry(A.ctx, entry({ description: "Aluguel" }));
    const mine = await myFinance(ana.ctx, today.slice(0, 7));
    expect(mine.rows.map((r) => r.amount)).toEqual(["3000.00"]);
    expect(mine.expected).toBe("3000.00");
    expect(mine.projection[0]!.total).toBe("3000.00");
    expect(JSON.stringify(mine)).not.toMatch(/segredo|Bia|Aluguel|Balance/);
    await expect(listEntries(ana.ctx, {})).rejects.toThrow(ForbiddenError);
    expect((await myFinance(B.ctx, today.slice(0, 7))).rows).toEqual([]);
  });

  it("recusa pessoa de outro escritório e edição sem o campo mantém o vínculo", async () => {
    await expect(createEntry(A.ctx, entry({ memberUserId: B.ctx.userId }))).rejects.toThrow(ValidationError);
    const { id } = await createEntry(A.ctx, entry({ memberUserId: ana.ctx.userId }));
    const { installments: _i, ...rest } = entry({});
    void _i;
    await updateEntry(A.ctx, id, rest);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id } })).memberUserId).toBe(ana.ctx.userId);
  });

  it("só quem administra a equipe define o vínculo", async () => {
    const m = await db.membership.findFirstOrThrow({ where: { organizationId: A.org.id, userId: ana.ctx.userId } });
    await expect(setEmploymentType(ana.ctx, m.id, "CLT")).rejects.toThrow(ForbiddenError);
    await setEmploymentType(A.ctx, m.id, "CLT");
    expect((await listCollaborators(A.ctx)).map((c) => c.id)).toEqual([ana.ctx.userId]);
  });
});
