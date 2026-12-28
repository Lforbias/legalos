import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { exportList } from "@/server/services/export.service";
import { clientStatementPdf, paymentReceiptPdf, screenTable } from "@/server/services/finance-docs.service";
import { createAccount, registerPayment, reversePayment } from "@/server/services/finance.service";
import { thirdPartyReceive, thirdPartyStatement } from "@/server/services/ledger.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const today = todayYmd("America/Sao_Paulo");
const pdfMagic = (b: Uint8Array) => Buffer.from(b.slice(0, 4)).toString();

describe("recibo, extrato e exportações do financeiro", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let ana: Awaited<ReturnType<typeof addMember>>;
  let maria: string;
  let entry: string;
  let secretEntry: string;
  let secretCase: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("docfin-a");
    B = await makeOrgWithOwner("docfin-b");
    ana = await addMember(A.org.id, "ASSISTANT", "docfin-ana");
    maria = (await db.client.create({ data: { organizationId: A.org.id, type: "PERSON", name: "Maria da Silva" } })).id;
    secretCase = (await db.case.create({ data: { organizationId: A.org.id, title: "Sigiloso", confidential: true, createdById: A.owner.id } })).id;
    const data = { organizationId: A.org.id, kind: "RECEIVABLE" as const, type: "FEE" as const, issueDate: ymdToDate(addDays(today, -10)), dueDate: ymdToDate(today), clientId: maria };
    entry = (await db.financeEntry.create({ data: { ...data, description: "Honorários abertos", amount: "500.00" } })).id;
    secretEntry = (await db.financeEntry.create({ data: { ...data, description: "Segredo", amount: "90.00", caseId: secretCase } })).id;
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("recibo só para recebimento ativo, de quem pode ver o financeiro e do próprio escritório", async () => {
    const account = await createAccount(A.ctx, { name: "Caixa docfin", kind: "CASH", initialBalance: "0,00", openingDate: "" });
    await registerPayment(A.ctx, entry, { amount: "200,00", paidOn: today, accountId: account.id, method: "PIX", note: "" });
    const pay = (await db.financePayment.findFirstOrThrow({ where: { entryId: entry } })).id;
    expect(pdfMagic((await paymentReceiptPdf(A.ctx, entry, pay)).bytes)).toBe("%PDF");
    await expect(paymentReceiptPdf(B.ctx, entry, pay)).rejects.toBeInstanceOf(NotFoundError);
    await expect(paymentReceiptPdf({ ...ana.ctx, permissions: new Set() }, entry, pay)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(paymentReceiptPdf(A.ctx, secretEntry, pay)).rejects.toBeInstanceOf(NotFoundError);
    await reversePayment(A.ctx, pay, "lançado errado");
    await expect(paymentReceiptPdf(A.ctx, entry, pay)).rejects.toBeInstanceOf(ValidationError);
  });

  it("extrato soma entradas e saldo do cliente e não vaza para outro escritório", async () => {
    await thirdPartyReceive(A.ctx, { clientId: maria, amount: "1.000,00", date: today, description: "Alvará recebido" });
    const s = await thirdPartyStatement(A.ctx, maria);
    expect(s).toMatchObject({ opening: "0.00", inflow: "1000.00", outflow: "0.00", balance: "1000.00" });
    expect((await thirdPartyStatement(A.ctx, maria, { from: addDays(today, 1), to: addDays(today, 2) })).opening).toBe("1000.00");
    expect(pdfMagic((await clientStatementPdf(A.ctx, maria, {})).bytes)).toBe("%PDF");
    await expect(thirdPartyStatement(B.ctx, maria)).rejects.toBeInstanceOf(NotFoundError);
    await expect(thirdPartyStatement({ ...ana.ctx, permissions: new Set() }, maria)).rejects.toBeInstanceOf(ForbiddenError);
    const table = await screenTable(A.ctx, "terceiros", { from: today, to: today, year: 2026, q: "", account: "", by: "client" });
    expect(table.rows[0]).toEqual(["Maria da Silva", 1000, today]);
  });

  it("exportação filtrada leva só o filtro e continua respeitando o sigilo", async () => {
    const all = await exportList(A.ctx, "lancamentos", new URLSearchParams("tipo=lancamentos&status=aberto&q=Honor"));
    expect(all.rows.map((r) => r[0])).toEqual(["Honorários abertos"]);
    const clients = await exportList(A.ctx, "clientes", new URLSearchParams("tipo=clientes&q=ninguem"));
    expect(clients.rows).toHaveLength(0);
    const cases = await exportList(ana.ctx, "processos", new URLSearchParams("tipo=processos&q=Sigiloso"));
    expect(cases.rows).toHaveLength(0);
    const fin = { ...ana.ctx, permissions: new Set(["finance:read"] as const) };
    const hidden = await exportList(fin, "lancamentos", new URLSearchParams("tipo=lancamentos&status=todos"));
    expect(JSON.stringify(hidden.rows)).not.toContain("Segredo");
    await expect(exportList({ ...ana.ctx, permissions: new Set() }, "lancamentos", new URLSearchParams("status=todos"))).rejects.toBeInstanceOf(ForbiddenError);
  });
});
