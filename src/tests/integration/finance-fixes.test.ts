import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { addMonthsClamped } from "@/lib/finance/money";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { importStatementCsv } from "@/server/services/bank-reconciliation.service";
import { approveConfident, listReviewItems, runBpoRoutine } from "@/server/services/bpo.service";
import { createCase } from "@/server/services/case.service";
import { createClient } from "@/server/services/client.service";
import { __setFeeBaseForTests, createFeeCharge, handleFeeWebhook, listFeeCharges, saveFeeAsaasConfig, setFeeAsaasEnabled } from "@/server/services/fee-charge.service";
import { cancelEntry, createAccount, createCategory, createEntry, registerPayment } from "@/server/services/finance.service";
import { accountantPackage, closePeriod, incomeStatement, ledgerStatement, listLedgerAccounts, setCategoryLedgerAccount, syncLedger, thirdPartyOverview, thirdPartyReceive, thirdPartyRetainFee, thirdPartyReverse, thirdPartyTransfer } from "@/server/services/ledger.service";
import { startFakeAsaas } from "./fake-asaas";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const PREV = addMonthsClamped(`${TODAY.slice(0, 7)}-01`, -1);
const br = (ymd: string) => `${ymd.slice(8)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
const entry = (o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "500,00", issueDate: TODAY, dueDate: TODAY, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });

async function office(label: string) {
  const A = await makeOrgWithOwner(label);
  const acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "1.000,00", openingDate: PREV });
  const client = await createClient(A.ctx, clientBase("João Pereira Lima", "529.982.247-25"));
  return { ...A, acc, client };
}

describe("correções do financeiro", () => {
  it("retenção é tudo ou nada: conta inválida não tira dinheiro da custódia", async () => {
    const A = await office("fix-ret");
    await thirdPartyReceive(A.ctx, { clientId: A.client.id, amount: "1.000,00", date: TODAY, description: "Alvará" });
    await expect(thirdPartyRetainFee(A.ctx, { clientId: A.client.id, amount: "300,00", date: TODAY, description: "êxito", accountId: "00000000-0000-4000-8000-000000000000" })).rejects.toBeInstanceOf(ValidationError);
    expect((await thirdPartyOverview(A.ctx)).total).toBe("1000.00");
    expect(await db.financeEntry.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("estorno de dinheiro de terceiros: desfaz, audita, não repete e não deixa saldo negativo", async () => {
    const A = await office("fix-est");
    const lawyer = await addMember(A.org.id, "LAWYER", "fix-est-law");
    const rec = await thirdPartyReceive(A.ctx, { clientId: A.client.id, amount: "1.000,00", date: TODAY, description: "Alvará" });
    const ret = await thirdPartyRetainFee(A.ctx, { clientId: A.client.id, amount: "300,00", date: TODAY, description: "êxito", accountId: A.acc.id });
    await expect(thirdPartyReverse(lawyer.ctx, ret.id, "motivo válido")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(thirdPartyReverse(A.ctx, ret.id, "x")).rejects.toBeInstanceOf(ValidationError);
    await expect(thirdPartyReverse(A.ctx, rec.id, "valor digitado errado")).rejects.toBeInstanceOf(ConflictError); // já retido em parte
    await thirdPartyReverse(A.ctx, ret.id, "percentual errado");
    expect((await thirdPartyOverview(A.ctx)).total).toBe("1000.00");
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: ret.entryId }, include: { payments: true } }))).toMatchObject({ status: "CANCELED", payments: [{ reversedById: A.ctx.userId }] });
    expect((await incomeStatement(A.ctx, { from: PREV, to: TODAY })).totalRevenue).toBe("0.00");
    await expect(thirdPartyReverse(A.ctx, ret.id, "de novo não")).rejects.toBeInstanceOf(ConflictError);
    await thirdPartyReverse(A.ctx, rec.id, "valor digitado errado");
    const ov = await thirdPartyOverview(A.ctx);
    expect(ov).toMatchObject({ total: "0.00", consistent: true });
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "ledger.third_party_reverse" } })).toBe(2);
    // repasse também estorna
    await thirdPartyReceive(A.ctx, { clientId: A.client.id, amount: "100,00", date: TODAY, description: "Depósito" });
    const tr = await thirdPartyTransfer(A.ctx, { clientId: A.client.id, amount: "100,00", date: TODAY, description: "Repasse" });
    await thirdPartyReverse(A.ctx, tr.id, "não foi transferido");
    expect((await thirdPartyOverview(A.ctx)).total).toBe("100.00");
  });

  it("aprovação em lote não baixa título só porque o valor bate", async () => {
    const prev = process.env.LEGALOS_FIN_CONCILIACAO;
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    try {
      const A = await office("fix-bpo");
      const far = await createEntry(A.ctx, entry({ clientId: A.client.id, amount: "500,00", issueDate: PREV, dueDate: addDays(TODAY, -20) }));
      const named = await createEntry(A.ctx, entry({ clientId: A.client.id, amount: "700,00", issueDate: PREV, dueDate: addDays(TODAY, -20) }));
      await importStatementCsv(A.ctx, { accountId: A.acc.id, fileName: "e.csv", mapping: { date: "Data", description: "Histórico", amount: "Valor" }, content: ["Data;Histórico;Valor", `${br(TODAY)};DEPOSITO EM DINHEIRO;500,00`, `${br(TODAY)};PIX JOAO PEREIRA;700,00`].join("\n") });
      await runBpoRoutine(A.ctx, "DAILY");
      const items = await listReviewItems(A.ctx, { kind: "CLASSIFY_STATEMENT_LINE" });
      expect(items.map((i) => i.confidence).sort()).toEqual([68, 92]);
      // apontamento gravado pela regra antiga (92 só pelo valor) é reconferido
      await db.reviewItem.updateMany({ where: { organizationId: A.org.id }, data: { confidence: 92 } });
      expect(await approveConfident(A.ctx)).toEqual({ approved: 1, failed: 0 });
      expect((await db.financeEntry.findUniqueOrThrow({ where: { id: far.id } })).status).toBe("OPEN");
      expect((await db.financeEntry.findUniqueOrThrow({ where: { id: named.id } })).status).toBe("PAID");
    } finally {
      if (prev === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO;
      else process.env.LEGALOS_FIN_CONCILIACAO = prev;
    }
  });

  it("processo sigiloso não vaza no razão, no pacote do contador, em terceiros nem na fila", async () => {
    const prev = process.env.LEGALOS_FIN_CONCILIACAO;
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    try {
      const A = await office("fix-sig");
      const fin = await addMember(A.org.id, "FINANCE", "fix-sig-fin");
      const secret = await createCase(A.ctx, { number: "", legacyNumber: "", title: "Caso reservado", area: "Cível", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE", phase: "", distributedAt: "", confidential: true, notes: "", responsibleId: "", clientId: A.client.id, clientRole: "PLAINTIFF" });
      const e = await createEntry(A.ctx, entry({ clientId: A.client.id, caseId: secret.id, description: "SEGREDO honorários", counterparty: "SEGREDO parte" }));
      await thirdPartyReceive(A.ctx, { clientId: A.client.id, caseId: secret.id, amount: "10,00", date: TODAY, description: "SEGREDO alvará" });
      await importStatementCsv(A.ctx, { accountId: A.acc.id, fileName: "e.csv", mapping: { date: "Data", description: "Histórico", amount: "Valor" }, content: ["Data;Histórico;Valor", `${br(TODAY)};CREDITO;500,00`].join("\n") });
      await runBpoRoutine(A.ctx, "DAILY");
      const revenue = (await listLedgerAccounts(A.ctx)).find((a) => a.code === "4.1.1")!;
      const range = { from: PREV, to: TODAY };
      expect((await ledgerStatement(A.ctx, revenue.id, range)).lines[0]!.description).toContain("SEGREDO");
      expect(JSON.stringify(await ledgerStatement(fin.ctx, revenue.id, range))).not.toContain("SEGREDO");
      expect(JSON.stringify((await accountantPackage(fin.ctx, TODAY.slice(0, 7))).files)).not.toContain("SEGREDO");
      expect(JSON.stringify(await thirdPartyOverview(fin.ctx))).not.toContain("SEGREDO");
      expect(JSON.stringify(await listReviewItems(fin.ctx))).not.toContain("SEGREDO");
      expect(JSON.stringify(await listReviewItems(A.ctx))).toContain("SEGREDO");
      expect(await approveConfident(fin.ctx)).toEqual({ approved: 0, failed: 0 });
      expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("OPEN");
    } finally {
      if (prev === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO;
      else process.env.LEGALOS_FIN_CONCILIACAO = prev;
    }
  });

  it("mudar a conta ou o nome da categoria não reescreve mês fechado", async () => {
    const A = await office("fix-cat");
    const cat = await createCategory(A.ctx, { name: "Consultoria", color: "" });
    await createEntry(A.ctx, entry({ clientId: A.client.id, categoryId: cat.id, issueDate: PREV, dueDate: PREV }));
    await syncLedger(A.ctx);
    await closePeriod(A.ctx, PREV.slice(0, 7));
    await db.financeCategory.update({ where: { id: cat.id }, data: { name: "Êxito" } });
    expect(await syncLedger(A.ctx, { force: true })).toMatchObject({ reversed: 0, created: 0, replaced: 0 });
    const other = (await listLedgerAccounts(A.ctx)).find((a) => a.code === "4.1.9")!;
    await setCategoryLedgerAccount(A.ctx, cat.id, other.id);
    expect(await syncLedger(A.ctx, { force: true })).toMatchObject({ reversed: 0, created: 0, replaced: 0 });
    const dre = await incomeStatement(A.ctx, { from: PREV, to: TODAY });
    expect(dre.revenue).toMatchObject([{ code: "4.1.1", total: "500.00" }]);
  });

  describe("cobrança em duplicidade", () => {
    const fake = startFakeAsaas();
    const oldKey = process.env.MFA_ENCRYPTION_KEY;
    beforeAll(async () => {
      process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
      __setFeeBaseForTests(await fake.start());
    });
    afterAll(async () => {
      __setFeeBaseForTests(undefined);
      if (oldKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
      else process.env.MFA_ENCRYPTION_KEY = oldKey;
      await fake.stop();
    });

    it("vencida e clique duplo não geram outra; baixa e cancelamento avisam; recebimento sobrando é apontado", async () => {
      const A = await office("fix-fee");
      await saveFeeAsaasConfig(A.ctx, { apiKey: "chave-de-teste-asaas-1234567890", sandbox: true, accountId: A.acc.id });
      await setFeeAsaasEnabled(A.ctx, true);
      const e = await createEntry(A.ctx, entry({ clientId: A.client.id }));
      const both = await Promise.allSettled([createFeeCharge(A.ctx, e.id, "PIX"), createFeeCharge(A.ctx, e.id, "BOLETO")]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const [ch] = await listFeeCharges(A.ctx, e.id);
      await db.feeCharge.update({ where: { id: ch!.id }, data: { status: "OVERDUE" } });
      await expect(createFeeCharge(A.ctx, e.id, "PIX")).rejects.toBeInstanceOf(ConflictError);
      const warned = () => db.notification.count({ where: { organizationId: A.org.id, dedupeKey: { startsWith: `opencharge:${ch!.id}:` } } });
      await registerPayment(A.ctx, e.id, { amount: "500,00", paidOn: TODAY, accountId: A.acc.id, method: "Dinheiro", note: "" });
      expect(await warned()).toBeGreaterThan(0);
      const token = (await db.feeAsaasConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } })).webhookToken;
      await handleFeeWebhook(A.org.id, token, { payment: { id: ch!.asaasPaymentId, status: "RECEIVED", value: 500, paymentDate: TODAY } });
      expect(await db.notification.count({ where: { organizationId: A.org.id, dedupeKey: { startsWith: `feeunapplied:${ch!.id}:` } } })).toBeGreaterThan(0);
      expect(await db.financePayment.count({ where: { entryId: e.id } })).toBe(1);

      const c = await createEntry(A.ctx, entry({ clientId: A.client.id }));
      const other = await createFeeCharge(A.ctx, c.id, "PIX");
      await cancelEntry(A.ctx, c.id, "cobrado errado");
      expect(await db.notification.count({ where: { organizationId: A.org.id, dedupeKey: { startsWith: `opencharge:${other.id}:` } } })).toBeGreaterThan(0);
    });
  });
});
