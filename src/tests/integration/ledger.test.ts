import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError, NotFoundError } from "@/lib/permissions/check";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { addMonthsClamped } from "@/lib/finance/money";
import { createClient } from "@/server/services/client.service";
import { cancelEntry, createAccount, createCategory, createEntry, registerPayment, reversePayment, updateEntry, updateAccount } from "@/server/services/finance.service";
import { accountantPackage, balanceSheet, closePeriod, createLedgerAccount, incomeCashCheck, incomeStatement, listLedgerAccounts, periodChecklist, profitability, reopenPeriod, setCategoryLedgerAccount, syncLedger, thirdPartyOverview, thirdPartyReceive, thirdPartyRetainFee, thirdPartyTransfer, trialBalance } from "@/server/services/ledger.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const THIS_MONTH = TODAY.slice(0, 7);
const PREV = addMonthsClamped(`${THIS_MONTH}-01`, -1);
const PREV_MONTH = PREV.slice(0, 7);
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
const entry = (o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "1.000,00", issueDate: PREV, dueDate: PREV, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });
const pay = (accountId: string, o: Record<string, unknown> = {}) => ({ amount: "1.000,00", paidOn: PREV, accountId, method: "PIX", note: "", ...o });
const sumNet = (rows: { code: string; debit: string; credit: string }[], code: string) => rows.filter((r) => r.code === code).reduce((a, r) => a + Number(r.debit) - Number(r.credit), 0);

describe("Contabilidade — razão de partida dobrada derivado do gerencial", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  let client: { id: string };
  const from = `${PREV_MONTH}-01`;
  const to = TODAY;

  beforeAll(async () => {
    A = await makeOrgWithOwner("led-a");
    B = await makeOrgWithOwner("led-b");
    lawyer = await addMember(A.org.id, "LAWYER", "led-law");
    acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "5.000,00", openingDate: PREV });
    client = await createClient(A.ctx, clientBase("Maria Cliente", "529.982.247-25"));
  });

  it("cria o plano padrão e uma conta contábil por banco; só quem gerencia mexe no plano", async () => {
    const chart = await listLedgerAccounts(A.ctx);
    expect(chart.find((a) => a.code === "4.1.1")?.name).toBe("Honorários contratuais");
    expect(chart.find((a) => a.code === "1.1.1.01")?.financeAccountId).toBe(acc.id);
    expect(chart.find((a) => a.code === "2.1.2")?.thirdParty).toBe(true);
    await expect(createLedgerAccount(lawyer.ctx, { code: "5.1.20", name: "Teste", type: "EXPENSE" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createLedgerAccount(A.ctx, { code: "5.1.20", name: "Material de escritório", type: "ASSET" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createLedgerAccount(A.ctx, { code: "5.1.1.1", name: "Salários", type: "EXPENSE" })).rejects.toBeInstanceOf(ValidationError); // 5.1.1 é analítica
    const novo = await createLedgerAccount(A.ctx, { code: "5.1.20", name: "Material de escritório", type: "EXPENSE" });
    expect(novo.code).toBe("5.1.20");
    await expect(createLedgerAccount(A.ctx, { code: "5.1.20", name: "Duplicada", type: "EXPENSE" })).rejects.toBeInstanceOf(ConflictError);
  });

  it("emissão gera receita por competência; a baixa move o banco; estorno desfaz — e o balancete sempre fecha", async () => {
    const e = await createEntry(A.ctx, entry({ clientId: client.id, description: "Honorários de maio" }));
    const exp = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", amount: "300,00", counterparty: "Imobiliária" }));
    let tb = await trialBalance(A.ctx, { from, to });
    expect(tb.balanced).toBe(true);
    expect(sumNet(tb.rows, "1.1.3")).toBe(1000); // a receber
    expect(sumNet(tb.rows, "4.1.1")).toBe(-1000); // receita (crédito)
    expect(sumNet(tb.rows, "2.1.1")).toBe(-300);
    expect(sumNet(tb.rows, "1.1.1.01")).toBe(5000); // saldo de abertura
    const p = await registerPayment(A.ctx, e.id, pay(acc.id));
    await registerPayment(A.ctx, exp.id, pay(acc.id, { amount: "300,00" }));
    tb = await trialBalance(A.ctx, { from, to });
    expect(sumNet(tb.rows, "1.1.1.01")).toBe(5000 + 1000 - 300);
    expect(sumNet(tb.rows, "1.1.3")).toBe(0);
    expect(sumNet(tb.rows, "2.1.1")).toBe(0);
    const dre = await incomeStatement(A.ctx, { from, to });
    expect(dre.totalRevenue).toBe("1000.00");
    expect(dre.totalExpense).toBe("300.00");
    expect(dre.result).toBe("700.00");
    expect(dre.margin).toBe(70);
    const bs = await balanceSheet(A.ctx, to);
    expect(bs.balanced).toBe(true);
    expect(bs.accumulatedResult).toBe("700.00");
    await reversePayment(A.ctx, p.id, "Cheque devolvido");
    tb = await trialBalance(A.ctx, { from, to });
    expect(sumNet(tb.rows, "1.1.3")).toBe(1000);
    expect(tb.balanced).toBe(true);
  });

  it("a sincronização é idempotente e acompanha edição e cancelamento em mês aberto", async () => {
    const before = await db.journalEntry.count({ where: { organizationId: A.org.id } });
    const again = await syncLedger(A.ctx, { force: true });
    expect(again).toMatchObject({ created: 0, replaced: 0, reversed: 0, removed: 0 });
    expect(await db.journalEntry.count({ where: { organizationId: A.org.id } })).toBe(before);
    const x = await createEntry(A.ctx, entry({ clientId: client.id, description: "A editar", amount: "200,00", issueDate: TODAY, dueDate: TODAY }));
    await updateEntry(A.ctx, x.id, { ...entry({ clientId: client.id, description: "A editar", amount: "250,00", issueDate: TODAY, dueDate: TODAY }) });
    let tb = await trialBalance(A.ctx, { from: `${THIS_MONTH}-01`, to: TODAY });
    expect(sumNet(tb.rows, "4.1.1")).toBe(-250);
    await cancelEntry(A.ctx, x.id, "Lançado por engano");
    tb = await trialBalance(A.ctx, { from: `${THIS_MONTH}-01`, to: TODAY });
    expect(sumNet(tb.rows, "4.1.1")).toBe(0);
  });

  it("categoria define a conta de despesa (por nome ou por mapeamento) e a rentabilidade por cliente soma receita − despesa", async () => {
    const cat = await createCategory(A.ctx, { name: "Software e sistemas", color: "" });
    await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Assinatura", amount: "100,00", categoryId: cat.id }));
    let tb = await trialBalance(A.ctx, { from, to });
    expect(sumNet(tb.rows, "5.1.4")).toBe(100);
    const chart = await listLedgerAccounts(A.ctx);
    const novo = chart.find((a) => a.code === "5.1.20")!;
    await setCategoryLedgerAccount(A.ctx, cat.id, novo.id);
    tb = await trialBalance(A.ctx, { from, to });
    expect(sumNet(tb.rows, "5.1.4")).toBe(0);
    expect(sumNet(tb.rows, "5.1.20")).toBe(100);
    await expect(setCategoryLedgerAccount(A.ctx, cat.id, chart.find((a) => a.code === "1.1.3")!.id)).rejects.toBeInstanceOf(ValidationError);
    const byClient = await profitability(A.ctx, { from, to, by: "client" });
    const maria = byClient.find((r) => r.id === client.id)!;
    expect(maria.revenue).toBe("1000.00");
    expect(maria.margin).toBe(100);
  });

  it("dinheiro de terceiros fica separado do resultado, não deixa repassar mais que o saldo e a retenção de honorários vira receita", async () => {
    await thirdPartyReceive(A.ctx, { clientId: client.id, amount: "10.000,00", date: PREV, description: "Alvará processo 123" });
    let ov = await thirdPartyOverview(A.ctx);
    expect(ov.total).toBe("10000.00");
    expect(ov.consistent).toBe(true);
    const dreAntes = await incomeStatement(A.ctx, { from, to });
    await expect(thirdPartyTransfer(A.ctx, { clientId: client.id, amount: "10.000,01", date: PREV, description: "x" })).rejects.toBeInstanceOf(ValidationError);
    await thirdPartyTransfer(A.ctx, { clientId: client.id, amount: "6.000,00", date: TODAY, description: "Repasse parcial" });
    await expect(thirdPartyReceive(lawyer.ctx, { clientId: client.id, amount: "1,00", date: PREV, description: "sem permissão" })).rejects.toBeInstanceOf(ForbiddenError);
    await thirdPartyRetainFee(A.ctx, { clientId: client.id, amount: "2.000,00", date: TODAY, description: "30% de êxito", accountId: acc.id });
    ov = await thirdPartyOverview(A.ctx);
    expect(ov.clients.find((c) => c.clientId === client.id)?.balance).toBe("2000.00");
    expect(ov.consistent).toBe(true);
    const dre = await incomeStatement(A.ctx, { from, to });
    expect(Number(dre.totalRevenue) - Number(dreAntes.totalRevenue)).toBe(2000); // só os honorários retidos são receita
    expect((await trialBalance(A.ctx, { from, to })).balanced).toBe(true);
    await expect(thirdPartyReceive(A.ctx, { clientId: client.id, amount: "1,00", date: addDays(TODAY, 3), description: "futuro" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("DRE informa o que entrou de verdade; fechamento sem extrato avisa; corrigir o saldo inicial refaz o razão", async () => {
    const before = await incomeCashCheck(A.ctx, { from: `${THIS_MONTH}-01`, to: TODAY });
    const later = await createEntry(A.ctx, entry({ clientId: client.id, description: "Parcela futura", amount: "700,00", issueDate: TODAY, dueDate: addDays(TODAY, 90) }));
    const after = await incomeCashCheck(A.ctx, { from: `${THIS_MONTH}-01`, to: TODAY });
    expect(after.received).toBe(before.received);
    expect(Number(after.dueLater) - Number(before.dueLater)).toBe(700);
    const bank = (await periodChecklist(A.ctx, PREV_MONTH)).checks.find((c) => c.key === "bank")!;
    expect(bank).toMatchObject({ ok: false, blocker: false, label: "Nenhum extrato importado" });
    await updateAccount(A.ctx, acc.id, { name: "Itaú PJ", kind: "CHECKING", initialBalance: "5.100,00", openingDate: PREV });
    expect(sumNet((await trialBalance(A.ctx, { from, to })).rows, "1.1.1.01")).toBeGreaterThan(0);
    await expect(updateAccount(B.ctx, acc.id, { name: "Invasão", kind: "CASH", initialBalance: "", openingDate: "" })).rejects.toBeInstanceOf(NotFoundError);
    await updateAccount(A.ctx, acc.id, { name: "Itaú", kind: "CHECKING", initialBalance: "5.000,00", openingDate: PREV });
    await cancelEntry(A.ctx, later.id, "Só para o teste");
  });

  it("fechamento: confere pendências, trava o mês (inclusive no banco), estorna em mês corrente e reabre só do mais recente", async () => {
    const list = await periodChecklist(A.ctx, PREV_MONTH);
    expect(list.checks.find((c) => c.key === "balanced")?.ok).toBe(true);
    await expect(closePeriod(lawyer.ctx, PREV_MONTH)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(closePeriod(A.ctx, THIS_MONTH)).rejects.toBeInstanceOf(ConflictError); // mês corrente ainda não terminou
    const r = await closePeriod(A.ctx, PREV_MONTH);
    expect(Number(r.snapshot.debit)).toBeGreaterThan(0);
    await expect(closePeriod(A.ctx, PREV_MONTH)).rejects.toBeInstanceOf(ConflictError);
    // gerencial recusa mexer no mês fechado
    await expect(createEntry(A.ctx, entry({ description: "retroativo" }))).rejects.toThrow(/fechado/);
    const e = await db.financeEntry.findFirstOrThrow({ where: { organizationId: A.org.id, description: "Honorários de maio" } });
    await expect(updateEntry(A.ctx, e.id, entry({ clientId: client.id, description: "Honorários de maio", amount: "1.500,00" }))).rejects.toThrow(/fechado/);
    // o banco também recusa
    await expect(db.journalEntry.deleteMany({ where: { organizationId: A.org.id, date: new Date(`${PREV}T00:00:00Z`) } })).rejects.toThrow(/fechado/);
    // cancelar um título do mês fechado é permitido: o razão estorna no mês corrente, sem tocar o mês fechado
    const old = await createEntry(A.ctx, entry({ description: "Aluguel antigo", kind: "PAYABLE", type: "EXPENSE", amount: "50,00", issueDate: TODAY, dueDate: TODAY }));
    await cancelEntry(A.ctx, old.id, "teste");
    const snap = await trialBalance(A.ctx, { from, to: addDays(`${THIS_MONTH}-01`, -1) });
    expect(snap.balanced).toBe(true);
    await expect(reopenPeriod(lawyer.ctx, PREV_MONTH, "motivo válido")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reopenPeriod(A.ctx, PREV_MONTH, "x")).rejects.toBeInstanceOf(ValidationError);
    await reopenPeriod(A.ctx, PREV_MONTH, "Corrigir lançamento");
    expect((await periodChecklist(A.ctx, PREV_MONTH)).status).toBe("OPEN");
  });

  it("pacote do contador traz diário, balancete, DRE e títulos em aberto; outro escritório não enxerga nada", async () => {
    const pkg = await accountantPackage(A.ctx, PREV_MONTH);
    expect(Object.keys(pkg.files).sort()).toEqual(["balancete.csv", "diario.csv", "dre.csv", "titulos-em-aberto.csv"]);
    expect(pkg.files["diario.csv"]).toContain("Honorários de maio");
    expect(pkg.balanced).toBe(true);
    const other = await trialBalance(B.ctx, { from, to });
    expect(other.rows).toHaveLength(0);
    expect((await thirdPartyOverview(B.ctx)).clients).toHaveLength(0);
  });
});
