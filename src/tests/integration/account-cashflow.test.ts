import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import type { EntryInput } from "@/modules/finance/schemas";
import { importStatementCsv, reconcileStatementLine } from "@/server/services/bank-reconciliation.service";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { createAccount, createEntry, registerPayment } from "@/server/services/finance.service";
import { createClient } from "@/server/services/client.service";
import { filterCashflowRows } from "@/lib/finance/cashflow-filters";
import { addMember, makeOrgWithOwner } from "./helpers";
import type { ClientInput } from "@/modules/clients/schemas";

const MONTH = "2026-11";
const clientBase = (name: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document: "", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});
const entry = (o: Partial<EntryInput> = {}): EntryInput => ({
  kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100,00", issueDate: "2026-11-01", dueDate: "2026-11-10",
  accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o,
});

describe("fluxo de caixa mensal da conta", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  const prevFlag = process.env.LEGALOS_FIN_CONCILIACAO;

  beforeAll(async () => {
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    A = await makeOrgWithOwner("fluxo-A");
    B = await makeOrgWithOwner("fluxo-B");
    lawyer = await addMember(A.org.id, "LAWYER", "fluxo-law");
    acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
    await createAccount(B.ctx, { name: "Conta B", kind: "CHECKING", initialBalance: "", openingDate: "" });
  });
  afterAll(() => { if (prevFlag === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO; else process.env.LEGALOS_FIN_CONCILIACAO = prevFlag; });

  it("ordena pelo vencimento, separa projetado e real e isola a conta e o escritório", async () => {
    const openIn = await createEntry(A.ctx, entry({ description: "A receber aberto", amount: "200,00", dueDate: "2026-11-05", accountId: acc.id }));
    const openOut = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", amount: "80,00", dueDate: "2026-11-10", accountId: acc.id }));
    const paid = await createEntry(A.ctx, entry({ description: "Recebido sem conciliar", amount: "300,00", dueDate: "2026-11-15", accountId: acc.id }));
    const matched = await createEntry(A.ctx, entry({ description: "Recebido conciliado", amount: "100,00", dueDate: "2026-11-20", accountId: acc.id }));
    await createEntry(A.ctx, entry({ description: "Outro mês", amount: "50,00", dueDate: "2026-12-02", accountId: acc.id }));
    await registerPayment(A.ctx, paid.id, { amount: "300,00", paidOn: "2026-11-15", accountId: acc.id, method: "PIX", note: "" });

    await importStatementCsv(A.ctx, {
      accountId: acc.id, fileName: "extrato.csv", mapping: { date: "Data", description: "Histórico", amount: "Valor" },
      content: "Data;Histórico;Valor\n20/11/2026;PIX CLIENTE;100,00",
    });
    const line = await db.bankStatementLine.findFirstOrThrow({ where: { organizationId: A.org.id, description: "PIX CLIENTE" } });
    await reconcileStatementLine(A.ctx, line.importId, line.id, matched.id);

    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.map((r) => r.description)).toEqual(["A receber aberto", "Aluguel", "Recebido sem conciliar", "Recebido conciliado"]);
    expect(flow.openingProjected).toBe("1000.00");
    expect(flow.openingReal).toBe("1000.00");
    expect(flow.rows.map((r) => r.projectedAccumulated)).toEqual(["1200.00", "1120.00", "1420.00", "1520.00"]);
    expect(flow.rows.map((r) => r.realAccumulated)).toEqual(["1000.00", "1000.00", "1000.00", "1100.00"]);
    expect(flow.closingProjected).toBe("1520.00");
    expect(flow.closingReal).toBe("1100.00");
    expect(flow.rows.find((r) => r.id === matched.id)?.reconciled).toBe(true);
    expect(flow.rows.find((r) => r.id === paid.id)?.realAmount).toBe("0.00");
    expect(flow.rows.find((r) => r.id === openIn.id)?.projectedAmount).toBe("200.00");
    expect(flow.rows.find((r) => r.id === openIn.id)?.paidAmount).toBe("0.00");
    expect(flow.rows.find((r) => r.id === paid.id)?.paidAmount).toBe("300.00");
    expect(flow.rows.find((r) => r.id === openOut.id)?.kind).toBe("PAYABLE");

    await expect(accountMonthCashflow(lawyer.ctx, acc.id, MONTH)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(accountMonthCashflow(B.ctx, acc.id, MONTH)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("traz pendentes de meses anteriores por padrão e classifica o vencido", async () => {
    const C = await makeOrgWithOwner("fluxo-C");
    const conta = await createAccount(C.ctx, { name: "Caixa", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
    const overdue = await createEntry(C.ctx, entry({ description: "Honorários de outubro", amount: "50,00", issueDate: "2026-10-01", dueDate: "2026-10-20", accountId: conta.id }));
    const paidOpen = await createEntry(C.ctx, entry({ description: "Recebido em outubro sem conciliar", amount: "70,00", issueDate: "2026-10-01", dueDate: "2026-10-22", accountId: conta.id }));
    await createEntry(C.ctx, entry({ description: "Novembro", amount: "20,00", dueDate: "2026-11-08", accountId: conta.id }));
    await registerPayment(C.ctx, paidOpen.id, { amount: "70,00", paidOn: "2026-10-22", accountId: conta.id, method: "PIX", note: "" });

    const withPending = await accountMonthCashflow(C.ctx, conta.id, MONTH);
    expect(withPending.includePending).toBe(true);
    expect(withPending.rows.map((r) => r.description)).toEqual(["Honorários de outubro", "Recebido em outubro sem conciliar", "Novembro"]);
    expect(withPending.rows[0]?.priorPending).toBe(true);
    expect(withPending.rows[0]?.status).toBe("OPEN");
    expect(withPending.rows[1]?.priorPending).toBe(true);
    expect(withPending.rows[1]?.reconciled).toBe(false);
    expect(withPending.openingProjected).toBe("1070.00");
    expect(withPending.openingReal).toBe("1000.00");
    expect(withPending.closingProjected).toBe("1140.00");
    expect(withPending.closingReal).toBe("1000.00");

    const monthOnly = await accountMonthCashflow(C.ctx, conta.id, MONTH, false);
    expect(monthOnly.rows.map((r) => r.description)).toEqual(["Novembro"]);
    expect(monthOnly.rows.some((r) => r.id === overdue.id || r.id === paidOpen.id)).toBe(false);
    expect(monthOnly.closingProjected).toBe("1090.00");
  });

  it("filtra a lista sem mudar os saldos da conta", async () => {
    const D = await makeOrgWithOwner("fluxo-D");
    const conta = await createAccount(D.ctx, { name: "Filtro", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
    const ana = await createClient(D.ctx, clientBase("Ana Filtro"));
    const bruno = await createClient(D.ctx, clientBase("Bruno Filtro"));
    const receber = await createEntry(D.ctx, entry({ description: "Honorários Ana", amount: "200,00", dueDate: "2026-11-05", accountId: conta.id, clientId: ana.id }));
    const aluguel = await createEntry(D.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", amount: "80,00", dueDate: "2026-11-10", accountId: conta.id, clientId: ana.id, counterparty: "Imobiliária" }));
    await createEntry(D.ctx, entry({ description: "Honorários Bruno", amount: "50,00", dueDate: "2026-11-12", accountId: conta.id, clientId: bruno.id }));
    const pago = await createEntry(D.ctx, entry({ description: "Recebido Ana", amount: "30,00", dueDate: "2026-11-15", accountId: conta.id, clientId: ana.id }));
    await registerPayment(D.ctx, pago.id, { amount: "30,00", paidOn: "2026-11-15", accountId: conta.id, method: "PIX", note: "" });

    const flow = await accountMonthCashflow(D.ctx, conta.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === receber.id)?.clientId).toBe(ana.id);
    expect(flow.rows.find((r) => r.id === aluguel.id)?.counterparty).toBe("Imobiliária");
    expect(flow.closingProjected).toBe("1200.00");

    const byClient = filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: ana.id, supplier: "" }, "2026-11-20");
    expect(byClient.map((r) => r.description)).toEqual(["Honorários Ana", "Aluguel", "Recebido Ana"]);
    const bySupplier = filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "Imobiliária" }, "2026-11-20");
    expect(bySupplier.map((r) => r.description)).toEqual(["Aluguel"]);
    const both = filterCashflowRows(flow.rows, { status: "aberto", reconcile: "nao", clientId: ana.id, supplier: "Imobiliária" }, "2026-11-20");
    expect(both.map((r) => r.description)).toEqual(["Aluguel"]);
    const paid = filterCashflowRows(flow.rows, { status: "pago", reconcile: "todos", clientId: "", supplier: "" }, "2026-11-20");
    expect(paid.map((r) => r.description)).toEqual(["Recebido Ana"]);
    expect(flow.closingProjected).toBe("1200.00");
    expect(flow.closingReal).toBe("1000.00");
  });

  describe("baixa fora do mês do vencimento", () => {
    const setup = async (slug: string) => {
      const org = await makeOrgWithOwner(slug);
      const conta = await createAccount(org.ctx, { name: "Virada", kind: "CHECKING", initialBalance: "1.000,00", openingDate: "2026-01-01" });
      const add = (o: Partial<EntryInput>) => createEntry(org.ctx, entry({ issueDate: "2026-09-01", accountId: conta.id, ...o }));
      const pay = async (id: string, amount: string, paidOn: string, reconciled = true) => {
        const p = await registerPayment(org.ctx, id, { amount, paidOn, accountId: conta.id, method: "PIX", note: "" });
        if (reconciled) await db.financePayment.update({ where: { id: p.id }, data: { reconciledAt: new Date() } });
      };
      const flow = (month: string, pending = true) => accountMonthCashflow(org.ctx, conta.id, month, pending);
      return { add, pay, flow };
    };

    it("vencido num mês e recebido no seguinte entra no mês da baixa, com ou sem pendentes", async () => {
      const t = await setup("fluxo-atraso");
      const late = await t.add({ description: "Outubro pago em novembro", amount: "100,00", dueDate: "2026-10-20" });
      const rent = await t.add({ kind: "PAYABLE", type: "EXPENSE", description: "Conta de outubro", amount: "30,00", dueDate: "2026-10-25" });
      await t.pay(late.id, "100,00", "2026-11-03");
      await t.pay(rent.id, "30,00", "2026-11-04");

      for (const pending of [true, false]) {
        const nov = await t.flow("2026-11", pending);
        expect(nov.openingReal).toBe("1000.00");
        expect(nov.closingReal).toBe("1070.00");
        expect(nov.closingProjected).toBe("1070.00");
        expect(nov.rows.map((r) => [r.id, r.projectedAmount, r.realAmount, r.priorPending])).toEqual([
          [late.id, "100.00", "100.00", false],
          [rent.id, "30.00", "30.00", false],
        ]);
      }
      const oct = await t.flow("2026-10");
      expect(oct.rows).toEqual([]);
      expect(oct.closingReal).toBe("1000.00");
      const dec = await t.flow("2026-12");
      expect(dec.openingReal).toBe("1070.00");
      expect(dec.openingProjected).toBe("1070.00");
    });

    it("recebido antes do vencimento entra no mês da baixa, sem repetir no do vencimento", async () => {
      const t = await setup("fluxo-adiantado");
      const early = await t.add({ description: "Dezembro recebido em novembro", amount: "200,00", dueDate: "2026-12-15" });
      await t.pay(early.id, "200,00", "2026-11-10");

      for (const pending of [true, false]) {
        const nov = await t.flow("2026-11", pending);
        expect(nov.rows.map((r) => r.id)).toEqual([early.id]);
        expect(nov.closingReal).toBe("1200.00");
        expect(nov.closingProjected).toBe("1200.00");
        const dec = await t.flow("2026-12", pending);
        expect(dec.openingReal).toBe("1200.00");
        expect(dec.closingReal).toBe("1200.00");
        expect(dec.closingProjected).toBe("1200.00");
      }
    });

    it("parcelas em meses diferentes: cada mês leva a sua baixa e o saldo em aberto pelo vencimento", async () => {
      const t = await setup("fluxo-parcial");
      const e = await t.add({ description: "Parcial", amount: "100,00", dueDate: "2026-10-10" });
      await t.pay(e.id, "20,00", "2026-10-10");
      await t.pay(e.id, "30,00", "2026-11-10", false);
      await t.pay(e.id, "10,00", "2026-12-10");

      const oct = await t.flow("2026-10");
      expect([oct.closingProjected, oct.closingReal]).toEqual(["1060.00", "1020.00"]);
      const nov = await t.flow("2026-11");
      expect([nov.openingProjected, nov.openingReal]).toEqual(["1020.00", "1020.00"]);
      expect([nov.closingProjected, nov.closingReal]).toEqual(["1090.00", "1020.00"]);
      const novOnly = await t.flow("2026-11", false);
      expect([novOnly.closingProjected, novOnly.closingReal]).toEqual(["1050.00", "1020.00"]);
      const dec = await t.flow("2026-12");
      expect([dec.openingProjected, dec.openingReal]).toEqual(["1050.00", "1020.00"]);
      expect([dec.closingProjected, dec.closingReal]).toEqual(["1100.00", "1030.00"]);
    });

    it("mês futuro leva os em aberto de antes no projetado e mantém o real", async () => {
      const t = await setup("fluxo-futuro");
      await t.add({ description: "Aberto de dezembro", amount: "40,00", dueDate: "2026-12-05" });
      await t.add({ description: "Aberto de março", amount: "5,00", dueDate: "2027-03-05" });
      const feb = await t.flow("2027-02");
      expect([feb.openingProjected, feb.closingProjected, feb.closingReal]).toEqual(["1000.00", "1040.00", "1000.00"]);
      expect((await t.flow("2027-02", false)).rows).toEqual([]);
    });

    it("saldo final real é o saldo inicial mais as baixas conciliadas até o fim do mês", async () => {
      const t = await setup("fluxo-invariante");
      const a = await t.add({ description: "Lançamento A", amount: "11,00", dueDate: "2026-09-10" });
      const b = await t.add({ kind: "PAYABLE", type: "EXPENSE", description: "Lançamento B", amount: "7,00", dueDate: "2026-12-20" });
      const c = await t.add({ description: "Lançamento C", amount: "13,00", dueDate: "2026-10-10" });
      await t.pay(a.id, "11,00", "2026-11-02");
      await t.pay(b.id, "7,00", "2026-09-02");
      await t.pay(c.id, "13,00", "2026-10-02", false);
      const expected: [string, string][] = [["2026-09", "993.00"], ["2026-10", "993.00"], ["2026-11", "1004.00"], ["2026-12", "1004.00"], ["2027-01", "1004.00"]];
      let previous = "1000.00";
      for (const [month, closing] of expected) {
        for (const pending of [true, false]) {
          const flow = await t.flow(month, pending);
          expect([month, flow.openingReal, flow.closingReal]).toEqual([month, previous, closing]);
        }
        previous = closing;
      }
    });
  });
});
