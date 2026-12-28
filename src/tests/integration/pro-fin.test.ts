import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { fileDocument, getDocument, listRepository, uploadDocument } from "@/server/services/document.service";
import { createAccount, createEntry, getEntry, quickSettle, reversePayment } from "@/server/services/finance.service";
import { listFirstThings } from "@/server/services/first-things.service";
import { setDocumentSharing } from "@/server/services/portal.service";
import { rescheduleTask } from "@/server/services/task.service";
import { resolveTenantContext } from "@/server/services/tenant.service";
import { addMember, makeOrgWithOwner, makeUser, META } from "./helpers";

async function customMember(organizationId: string, key: string, permissions: string[]) {
  const role = await db.role.create({ data: { organizationId, key, name: key, permissions, isSystem: false } as never });
  const user = await makeUser(key.toLowerCase());
  await db.membership.create({ data: { organizationId, userId: user.id, roleId: role.id } });
  return { user, ctx: (await resolveTenantContext(user.id, organizationId, META)) as TenantContext };
}

describe("Recebi/Paguei, envio sem vínculo e “O que fazer primeiro”", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let clerk: Awaited<ReturnType<typeof customMember>>;
  let today: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("profin-A");
    B = await makeOrgWithOwner("profin-B");
    lawyer = await addMember(A.org.id, "LAWYER", "profin-law");
    clerk = await customMember(A.org.id, "PROFIN_CLERK", ["finance:read", "finance:write"]);
    today = todayYmd(A.ctx.timezone);
  });

  const entry = (over: Record<string, unknown> = {}) =>
    createEntry(A.ctx, { kind: "RECEIVABLE", type: "FEE", description: "Honorário", amount: "300,00", issueDate: today, dueDate: today, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...over });

  it("dá baixa do saldo com a data de hoje; a conta só é deduzida quando há uma única", async () => {
    const acc = await createAccount(A.ctx, { name: "Única", kind: "CHECKING", initialBalance: "", openingDate: "" });
    const e = await entry();
    await expect(quickSettle(lawyer.ctx, e.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(quickSettle(B.ctx, e.id)).rejects.toBeInstanceOf(NotFoundError);
    const r = await quickSettle(clerk.ctx, e.id);
    expect(r.amount).toBe("300.00");
    const after = await getEntry(A.ctx, e.id);
    expect(after.entry.status).toBe("PAID");
    expect(after.entry.payments[0]!.accountId).toBe(acc.id);
    expect(after.entry.payments[0]!.paidOn.toISOString().slice(0, 10)).toBe(today);
    await expect(quickSettle(A.ctx, e.id)).rejects.toBeInstanceOf(ConflictError);
    // desfazer continua exigindo finance:manage
    await expect(reversePayment(clerk.ctx, r.paymentId, "erro")).rejects.toBeInstanceOf(ForbiddenError);
    await reversePayment(A.ctx, r.paymentId, "Desfeito logo após o registro");
    expect((await getEntry(A.ctx, e.id)).entry.status).toBe("OPEN");

    await createAccount(A.ctx, { name: "Segunda", kind: "CASH", initialBalance: "", openingDate: "" });
    await expect(quickSettle(A.ctx, e.id)).rejects.toBeInstanceOf(ValidationError);
    expect((await quickSettle(A.ctx, e.id, acc.id)).amount).toBe("300.00");
  });

  it("não dá baixa em lançamento de processo sigiloso que a pessoa não vê", async () => {
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true } });
    const e = await entry({ caseId: secret.id });
    await expect(quickSettle(clerk.ctx, e.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("arquivo sem cliente nem processo é só de quem enviou, até ser vinculado", async () => {
    const file = { name: "recebido.pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") };
    await expect(uploadDocument(A.ctx, {}, file)).rejects.toBeInstanceOf(ValidationError);
    const doc = await uploadDocument(lawyer.ctx, {}, file, undefined, { allowUnfiled: true });
    expect((await listRepository(lawyer.ctx)).items.map((d) => d.id)).toContain(doc.id);
    expect((await listRepository(A.ctx)).items.map((d) => d.id)).not.toContain(doc.id);
    expect((await listRepository(lawyer.ctx, { scope: "client" })).items.map((d) => d.id)).not.toContain(doc.id);
    await expect(getDocument(A.ctx, doc.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getDocument(B.ctx, doc.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getDocument(lawyer.ctx, doc.id)).owner).toEqual({ case: null, client: null });
    await expect(setDocumentSharing(lawyer.ctx, doc.id, true)).rejects.toBeInstanceOf(NotFoundError);

    const other = await db.client.create({ data: { organizationId: B.org.id, type: "PERSON", name: "De fora" } });
    await expect(fileDocument(lawyer.ctx, doc.id, { clientId: other.id })).rejects.toBeInstanceOf(NotFoundError);
    const client = await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Da casa" } });
    await expect(fileDocument(A.ctx, doc.id, { clientId: client.id })).rejects.toBeInstanceOf(NotFoundError);
    await fileDocument(lawyer.ctx, doc.id, { clientId: client.id });
    expect((await getDocument(A.ctx, doc.id)).owner.client?.id).toBe(client.id);
    await expect(fileDocument(lawyer.ctx, doc.id, { clientId: client.id })).rejects.toBeInstanceOf(ConflictError);
  });

  it("lista prazos e as minhas tarefas, sem sigilo alheio; prazo não se adia e tarefa volta à data anterior", async () => {
    const open = await db.case.create({ data: { organizationId: A.org.id, title: "Aberto" } });
    const secret = await db.case.create({ data: { organizationId: A.org.id, title: "Secreto", confidential: true } });
    const yesterday = addDays(today, -1);
    await db.deadline.createMany({ data: [
      { organizationId: A.org.id, caseId: open.id, title: "Prazo validado", status: "VALIDATED", validatedById: A.owner.id, validatedAt: new Date(), dueDate: ymdToDate(yesterday), responsibleId: lawyer.user.id },
      { organizationId: A.org.id, caseId: open.id, title: "Prazo rascunho", dueDate: ymdToDate(today) },
      { organizationId: A.org.id, caseId: secret.id, title: "Prazo secreto", dueDate: ymdToDate(today) },
    ] });
    const task = await db.task.create({ data: { organizationId: A.org.id, title: "Minha tarefa", assigneeId: lawyer.user.id, dueDate: ymdToDate(today) } });
    await db.task.create({ data: { organizationId: A.org.id, title: "De outra pessoa", assigneeId: A.owner.id, dueDate: ymdToDate(today) } });

    const all = (await listFirstThings(lawyer.ctx))!;
    expect(all.map((i) => i.title)).toEqual(["Prazo validado", "Prazo rascunho", "Minha tarefa"]);
    expect(all[0]).toMatchObject({ canComplete: true, canPostpone: false });
    expect(all[1]).toMatchObject({ canComplete: false, canPostpone: false });
    expect(all[2]).toMatchObject({ canComplete: true, canPostpone: true });
    expect((await listFirstThings(lawyer.ctx, { mine: true }))!.map((i) => i.title)).toEqual(["Prazo validado", "Minha tarefa"]);
    expect(await listFirstThings(clerk.ctx)).toBeNull();

    await expect(rescheduleTask(clerk.ctx, task.id, addDays(today, 1))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(rescheduleTask(B.ctx, task.id, addDays(today, 1))).rejects.toBeInstanceOf(NotFoundError);
    const r = await rescheduleTask(lawyer.ctx, task.id, addDays(today, 1));
    expect(r.previous).toBe(today);
    expect((await listFirstThings(lawyer.ctx))!.map((i) => i.title)).not.toContain("Minha tarefa");
    await rescheduleTask(lawyer.ctx, task.id, r.previous);
    expect((await listFirstThings(lawyer.ctx))!.map((i) => i.title)).toContain("Minha tarefa");
  });
});
