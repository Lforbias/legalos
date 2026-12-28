import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { ValidationError } from "@/lib/permissions/check";
import { addMonthsClamped } from "@/lib/finance/money";
import { todayYmd } from "@/lib/dates/ymd";
import { renderPreviewPdf } from "@/lib/templates/pdf";
import { proposalText } from "@/modules/crm/proposal-text";
import { assistantOverview } from "@/server/services/bpo.service";
import { createClient } from "@/server/services/client.service";
import { createLead, createProposal, getProposal, listLeads, sendProposal } from "@/server/services/crm.service";
import { createFeeContract } from "@/server/services/fee-charge.service";
import { feeForecast } from "@/server/services/fee-forecast.service";
import { cancelEntry, createAccount, createEntry, listEntries, registerPayment } from "@/server/services/finance.service";
import { profitability } from "@/server/services/ledger.service";
import { makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const MONTH_START = `${TODAY.slice(0, 7)}-01`;
const entry = (o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorário", amount: "100,00", issueDate: TODAY, dueDate: TODAY, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });

describe("Financeiro e CRM: totais, imposto, rentabilidade, êxito, funil e proposta", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let client: { id: string };
  let other: { id: string };
  let caseId: string;

  beforeAll(async () => {
    A = await makeOrgWithOwner("finb");
    client = await createClient(A.ctx, clientBase("Mercado Bom Preço", "529.982.247-25"));
    other = await createClient(A.ctx, clientBase("Outro Cliente", "111.444.777-35"));
    const c = await db.case.create({ data: { organizationId: A.org.id, title: "Mercado x Fornecedor", claimValue: "10000.00", createdById: A.ctx.userId } });
    caseId = c.id;
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId, clientId: client.id, name: "Mercado Bom Preço", role: "PLAINTIFF", isOurClient: true } });
  });

  it("contrato de êxito guarda o processo (só do cliente) e entra na previsão", async () => {
    await expect(createFeeContract(A.ctx, { clientId: other.id, caseId, title: "Êxito", percent: "30" })).rejects.toBeInstanceOf(ValidationError);
    await createFeeContract(A.ctx, { clientId: client.id, caseId, title: "Êxito 30%", percent: "30" });
    const f = await feeForecast(A.ctx);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ caseId, fee: 3000 });
  });

  it("totais separam a receber, a pagar e diferença; cancelado não soma", async () => {
    const acc = await createAccount(A.ctx, { name: "Banco", kind: "CHECKING", initialBalance: "0,00", openingDate: TODAY });
    const rec = await createEntry(A.ctx, entry({ clientId: client.id, amount: "24.150,00", installments: "3" }));
    await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Custas", amount: "1.240,00", caseId }));
    const gone = await createEntry(A.ctx, entry({ clientId: client.id, amount: "999,00" }));
    await cancelEntry(A.ctx, gone.id, "Lançado por engano");

    let r = await listEntries(A.ctx);
    expect(r.totals.remaining).toEqual({ receivable: "24150.00", payable: "1240.00", difference: "22910.00" });
    r = await listEntries(A.ctx, { status: "todos" });
    expect(r.totals.amount).toEqual({ receivable: "24150.00", payable: "1240.00", difference: "22910.00" });
    expect((await listEntries(A.ctx, { status: "cancelado" })).totals.amount.receivable).toBe("999.00");
    expect((await listEntries(A.ctx, { kind: "PAYABLE" })).totals.remaining).toEqual({ receivable: "0.00", payable: "1240.00", difference: "-1240.00" });

    // imposto: a base por competência mostra o que vence depois do mês; por recebimento usa só o que entrou
    const comp = await assistantOverview(A.ctx);
    expect(comp.tax).toMatchObject({ base: "COMPETENCIA", baseAmount: "24150.00", futureDue: "16100.00", received: "0.00" });
    let received = await assistantOverview(A.ctx, { base: "RECEBIDO" });
    expect(received.tax).toMatchObject({ baseAmount: "0.00", total: "0.00" });
    await registerPayment(A.ctx, rec.ids[0]!, { accountId: acc.id, amount: "1.000,00", paidOn: TODAY, method: "PIX", note: "" });
    received = await assistantOverview(A.ctx, { base: "RECEBIDO", regime: "PRESUMIDO", issBp: 500 });
    expect(received.tax).toMatchObject({ baseAmount: "1000.00", received: "1000.00", total: "163.30" });
    expect(addMonthsClamped(MONTH_START, 1) > TODAY).toBe(true);
  });

  it("despesa do processo sem cliente desconta do cliente do processo na rentabilidade", async () => {
    const rows = await profitability(A.ctx, { from: MONTH_START, to: TODAY, by: "client" });
    expect(rows.find((r) => r.id === client.id)).toMatchObject({ revenue: "24150.00", expense: "1240.00", result: "22910.00" });
    expect(rows.find((r) => r.id === null)).toBeUndefined();
  });

  it("contagem e valores do funil acompanham a busca", async () => {
    const lead = (name: string, estimatedValue: string) => createLead(A.ctx, { name, type: "PERSON", email: "", phone: "", source: "", interest: "", estimatedValue, ownerId: "", nextActionDate: "", notes: "" });
    await lead("Padaria Central", "1.000,00");
    await lead("Oficina", "12.500,00");
    const all = await listLeads(A.ctx);
    expect(all.summary.find((s) => s.stage === "NEW")).toMatchObject({ _count: { _all: 2 } });
    const found = await listLeads(A.ctx, { q: "padaria" });
    const sum = found.summary.find((s) => s.stage === "NEW")!;
    expect(sum._count._all).toBe(1);
    expect(sum._sum.estimatedValue?.toString()).toBe("1000");
  });

  it("proposta enviada continua legível e vira PDF", async () => {
    const l = await createLead(A.ctx, { name: "Lead da proposta", type: "PERSON", email: "", phone: "", source: "", interest: "", estimatedValue: "", ownerId: "", nextActionDate: "", notes: "" });
    await createProposal(A.ctx, l.id, { title: "Assessoria mensal", amount: "1.500,00", description: "Pagamento até o dia 5.", validUntil: "" });
    const row = await db.proposal.findFirstOrThrow({ where: { leadId: l.id } });
    await sendProposal(A.ctx, row.id);
    const p = await getProposal(A.ctx, row.id);
    const text = proposalText(p, p.lead.name);
    expect(p.status).toBe("SENT");
    expect(text).toBe("# Assessoria mensal\n\nPara: Lead da proposta\nValor: R$ 1.500,00\n\nPagamento até o dia 5.");
    const pdf = await renderPreviewPdf(text, p.title, null, { final: true });
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });
});
