import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { createClient } from "@/server/services/client.service";
import { importStatementCsv } from "@/server/services/bank-reconciliation.service";
import { approveReview, assistantOverview, dismissReview, listReviewItems, rejectReview, runBpoRoutine, suggestClassification } from "@/server/services/bpo.service";
import { createAccount, createCategory, createEntry, registerPayment } from "@/server/services/finance.service";
import { FULL_TOOLS } from "@/server/services/rute-full-tools";
import { setRuteFeature } from "@/server/services/rute-settings.service";
import { callTool, type ToolScope } from "@/server/services/rute-tools.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const br = (ymd: string) => `${ymd.slice(8)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
const entry = (o: Record<string, unknown> = {}) => ({ kind: "PAYABLE", type: "EXPENSE", description: "Despesa", amount: "100,00", issueDate: TODAY, dueDate: TODAY, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });
const csv = (rows: string[][]) => ["Data;Histórico;Valor", ...rows.map((r) => r.join(";"))].join("\n");
const MAP = { date: "Data", description: "Histórico", amount: "Valor" };

describe("Assistente de BPO — rotina, fila de revisão e aprendizado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  let client: { id: string };
  let catSoftware: { id: string };
  let catAluguel: { id: string };
  const prevFlag = process.env.LEGALOS_FIN_CONCILIACAO;

  beforeAll(async () => {
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    A = await makeOrgWithOwner("bpo-a");
    B = await makeOrgWithOwner("bpo-b");
    lawyer = await addMember(A.org.id, "LAWYER", "bpo-law");
    acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "10.000,00", openingDate: addDays(TODAY, -40) });
    client = await createClient(A.ctx, clientBase("Maria Souza Oliveira", "529.982.247-25"));
    catSoftware = await createCategory(A.ctx, { name: "Software e sistemas", color: "" });
    catAluguel = await createCategory(A.ctx, { name: "Aluguel", color: "" });
  });
  afterAll(() => { if (prevFlag === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO; else process.env.LEGALOS_FIN_CONCILIACAO = prevFlag; });

  it("só quem lança no financeiro roda a rotina e decide; quem só consulta vê a fila", async () => {
    await expect(runBpoRoutine(lawyer.ctx, "DAILY")).rejects.toBeInstanceOf(ForbiddenError);
    const s = await runBpoRoutine(A.ctx, "DAILY");
    expect(s.createdTotal).toBe(0);
    expect(await listReviewItems(B.ctx)).toHaveLength(0);
  });

  it("extrato: casa com título aberto (alta confiança) e propõe lançar o que não existe; aprovar aprende", async () => {
    const aluguel = await createEntry(A.ctx, entry({ description: "Aluguel janeiro", amount: "3.000,00", dueDate: addDays(TODAY, -2), issueDate: addDays(TODAY, -10), counterparty: "Imobiliária Central", categoryId: catAluguel.id, accountId: acc.id }));
    await importStatementCsv(A.ctx, { accountId: acc.id, fileName: "extrato.csv", mapping: MAP, content: csv([
      [br(addDays(TODAY, -1)), "TED IMOBILIARIA CENTRAL", "-3.000,00"],
      [br(addDays(TODAY, -1)), "GOOGLE WORKSPACE 8847", "-120,00"],
    ]) });
    const run = await runBpoRoutine(A.ctx, "DAILY");
    expect(run.created.CLASSIFY_STATEMENT_LINE).toBe(2);
    const items = await listReviewItems(A.ctx, { kind: "CLASSIFY_STATEMENT_LINE" });
    const match = items.find((i) => (i.suggestion as { type: string }).type === "MATCH")!;
    expect(match.confidence).toBe(92);
    expect((match.suggestion as { entryId: string }).entryId).toBe(aluguel.id);
    const create = items.find((i) => (i.suggestion as { type: string }).type === "CREATE")!;
    expect(create.confidence).toBe(0);
    // saída sem categoria: o assistente exige a decisão
    await expect(approveReview(A.ctx, create.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(approveReview(lawyer.ctx, match.id)).rejects.toBeInstanceOf(ForbiddenError);
    await approveReview(A.ctx, match.id);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: aluguel.id } })).status).toBe("PAID");
    await approveReview(A.ctx, create.id, { categoryId: catSoftware.id });
    const line = await db.bankStatementLine.findFirstOrThrow({ where: { organizationId: A.org.id, description: { contains: "GOOGLE" } } });
    expect(line.status).toBe("MATCHED");
    expect(line.paymentId).toBeTruthy();
    const created = await db.financeEntry.findFirstOrThrow({ where: { organizationId: A.org.id, description: { contains: "GOOGLE" } } });
    expect(created).toMatchObject({ categoryId: catSoftware.id, status: "PAID" });
    await expect(approveReview(A.ctx, create.id)).rejects.toBeInstanceOf(ConflictError); // já tratado
    // aprendeu: o próximo extrato parecido já vem classificado
    const sug = await suggestClassification(A.ctx, "PAYABLE", "GOOGLE WORKSPACE 9912");
    expect(sug).toMatchObject({ categoryId: catSoftware.id, source: "RULE" });
    expect(sug.confidence).toBeGreaterThanOrEqual(70);
  });

  it("cobrança em atraso: gera o texto no tom certo, não repete a cada rotina e some quando paga", async () => {
    const e = await createEntry(A.ctx, entry({ kind: "RECEIVABLE", type: "FEE", description: "Honorários de fevereiro", amount: "1.500,00", clientId: client.id, categoryId: catAluguel.id, issueDate: addDays(TODAY, -40), dueDate: addDays(TODAY, -20), nfseNumber: undefined }));
    const r1 = await runBpoRoutine(A.ctx, "DAILY");
    expect(r1.created.OVERDUE_RECEIVABLE).toBe(1);
    const r2 = await runBpoRoutine(A.ctx, "DAILY");
    expect(r2.created.OVERDUE_RECEIVABLE ?? 0).toBe(0);
    const item = (await listReviewItems(A.ctx, { kind: "OVERDUE_RECEIVABLE" }))[0]!;
    expect(item.suggestion).toMatchObject({ tone: "firme", daysLate: 20 });
    expect((item.suggestion as { message: string }).message).toContain("Maria");
    await registerPayment(A.ctx, e.id, { amount: "1.500,00", paidOn: TODAY, accountId: acc.id, method: "PIX", note: "" });
    const r3 = await runBpoRoutine(A.ctx, "DAILY");
    expect(r3.autoResolved).toBeGreaterThanOrEqual(1);
    expect(await listReviewItems(A.ctx, { kind: "OVERDUE_RECEIVABLE" })).toHaveLength(0);
  });

  it("falta categoria/cliente e NFS-e: o assistente sugere, a pessoa corrige e a pendência some", async () => {
    const e = await createEntry(A.ctx, entry({ kind: "RECEIVABLE", type: "FEE", description: "Honorários Maria Souza Oliveira", amount: "800,00", dueDate: addDays(TODAY, 5) }));
    await runBpoRoutine(A.ctx, "WEEKLY");
    const link = (await listReviewItems(A.ctx, { kind: "MISSING_LINK" })).find((i) => i.subjectId === e.id)!;
    expect(link.suggestion).toMatchObject({ clientId: client.id, needsCategory: true, needsClient: true });
    await expect(approveReview(A.ctx, link.id)).rejects.toBeInstanceOf(ValidationError);
    await approveReview(A.ctx, link.id, { categoryId: catSoftware.id });
    expect(await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ categoryId: catSoftware.id, clientId: client.id });
    // honorário recebido sem nota
    await registerPayment(A.ctx, e.id, { amount: "800,00", paidOn: TODAY, accountId: acc.id, method: "PIX", note: "" });
    await runBpoRoutine(A.ctx, "WEEKLY");
    const nf = (await listReviewItems(A.ctx, { kind: "MISSING_NFSE" })).find((i) => i.subjectId === e.id)!;
    await expect(approveReview(A.ctx, nf.id, { nfseNumber: "  " })).rejects.toBeInstanceOf(ValidationError);
    await approveReview(A.ctx, nf.id, { nfseNumber: "2027/123" });
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).nfseNumber).toBe("2027/123");
  });

  it("duplicidade: aprovar cancela só o lançamento suspeito; rejeitar mantém os dois", async () => {
    const a = await createEntry(A.ctx, entry({ description: "Energia", amount: "412,33", counterparty: "Cia de Energia", dueDate: addDays(TODAY, 3), categoryId: catAluguel.id }));
    const b = await createEntry(A.ctx, entry({ description: "Energia (2ª via)", amount: "412,33", counterparty: "CIA DE ENERGIA", dueDate: addDays(TODAY, 5), categoryId: catAluguel.id }));
    await runBpoRoutine(A.ctx, "DAILY");
    const dup = (await listReviewItems(A.ctx, { kind: "DUPLICATE_SUSPECT" })).find((i) => i.subjectId === b.id)!;
    expect(dup.suggestion).toMatchObject({ keepId: a.id, cancelId: b.id });
    await approveReview(A.ctx, dup.id);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("CANCELED");
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("OPEN");
  });

  it("caixa: avisa quando o saldo projetado fica negativo e o painel mostra imposto estimado", async () => {
    await createEntry(A.ctx, entry({ description: "Folha grande", amount: "200.000,00", dueDate: addDays(TODAY, 10), categoryId: catAluguel.id, counterparty: "Folha" }));
    const r = await runBpoRoutine(A.ctx, "WEEKLY");
    expect(r.created.CASH_RISK).toBe(1);
    const risk = (await listReviewItems(A.ctx, { kind: "CASH_RISK" }))[0]!;
    expect(risk.suggestion).toMatchObject({ firstNegative: addDays(TODAY, 10) });
    const ov = await assistantOverview(A.ctx, { regime: "SIMPLES_IV" });
    expect(ov.cash.firstNegative).toBe(addDays(TODAY, 10));
    expect(ov.counts.CASH_RISK).toBe(1);
    expect(ov.tax.regime).toBe("SIMPLES_IV");
    expect(ov.lastRun?.cadence).toBe("WEEKLY");
    const presumido = await assistantOverview(A.ctx, { regime: "PRESUMIDO", issBp: 500 });
    expect(presumido.tax.lines.some((l) => l.name.startsWith("ISS (5,00%)"))).toBe(true);
    await dismissReview(A.ctx, risk.id, "Vamos antecipar recebimentos");
    await expect(rejectReview(A.ctx, risk.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await listReviewItems(A.ctx, { status: "DONE" })).some((i) => i.id === risk.id && i.resolutionNote?.includes("antecipar"))).toBe(true);
  });

  it("mensal: lembra de fechar o mês anterior depois do dia 5", async () => {
    const day = Number(TODAY.slice(8));
    const r = await runBpoRoutine(A.ctx, "MONTHLY");
    if (day >= 5) expect(r.created.PERIOD_BLOCKER).toBe(1);
    else expect(r.created.PERIOD_BLOCKER ?? 0).toBe(0);
    expect(r.ledger).toBeDefined();
  });

  it("o Rute enxerga o assistente, o balancete, a DRE e o dinheiro de terceiros (só leitura e respeitando permissão)", async () => {
    await setRuteFeature(A.ctx, "mcp", true, { consent: true });
    const origin = { via: "API" as const, connection: "test", provider: "API" };
    const READ = new Set<ToolScope>(["read"]);
    const names = ["assistente_bpo", "fila_revisao_bpo", "balancete", "dre", "balanco_patrimonial", "dinheiro_de_terceiros", "fechamento_do_mes"];
    for (const n of names) expect(FULL_TOOLS.find((t) => t.name === n)?.scope, n).toBe("read");
    const painel = await callTool(A.ctx, READ, origin, "assistente_bpo", {});
    expect(painel.ok).toBe(true);
    expect((painel.data as { aguardando: number }).aguardando).toBeGreaterThan(0);
    const dre = await callTool(A.ctx, READ, origin, "dre", { de: `${TODAY.slice(0, 7)}-01`, ate: TODAY });
    expect(dre.ok).toBe(true);
    expect((await callTool(A.ctx, READ, origin, "fila_revisao_bpo", {})).ok).toBe(true);
    expect((await callTool(A.ctx, READ, origin, "dre", { de: "abc", ate: TODAY })).status).toBe(422);
    expect((await callTool(lawyer.ctx, READ, origin, "balancete", { de: TODAY, ate: TODAY })).status).toBe(403);
  });
});
