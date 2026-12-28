import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { acertoContext, acertoPdf, createAcerto, listAcertos, registerAcertoTransfer, type SettlementInput } from "@/server/services/acerto.service";
import { createClient } from "@/server/services/client.service";
import { triggerFeeContract } from "@/server/services/fee-charge.service";
import { createAccount } from "@/server/services/finance.service";
import { thirdPartyOverview, thirdPartyReverse, trialBalance } from "@/server/services/ledger.service";
import { ignoreHuntItem, moneyHunt, restoreHuntItem } from "@/server/services/money-hunt.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });

describe("acerto do alvará e dinheiro parado", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let acc: { id: string };
  let client: { id: string };
  let caseId: string;
  let contractId: string;
  const input = (o: Partial<SettlementInput> = {}): SettlementInput => ({ requestKey: crypto.randomUUID(), clientId: client.id, caseId, contractId, gross: "38.400,00", fee: "11.520,00", expenses: [{ description: "Custas", amount: "200,00" }], date: TODAY, accountId: acc.id, checked: true, ...o });

  async function makeCase(title: string, movement: string | null, confidential = false) {
    const c = await db.case.create({ data: { organizationId: A.org.id, title, claimValue: "1000.00", confidential, createdById: A.ctx.userId } });
    await db.caseParty.create({ data: { organizationId: A.org.id, caseId: c.id, clientId: client.id, name: "Maria", role: "PLAINTIFF", isOurClient: true } });
    if (movement) await db.caseEvent.create({ data: { organizationId: A.org.id, caseId: c.id, source: "IMPORTED", kind: "DATAJUD_MOVEMENT", title: movement, occurredAt: new Date(), externalKey: `m:${c.id}` } });
    return c.id;
  }

  beforeAll(async () => {
    A = await makeOrgWithOwner("acerto-a");
    B = await makeOrgWithOwner("acerto-b");
    acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "0,00", openingDate: TODAY });
    client = await createClient(A.ctx, clientBase("Maria Cliente", "529.982.247-25"));
    caseId = await makeCase("Maria x Banco", "Expedido alvará de levantamento");
    contractId = (await db.feeContract.create({ data: { organizationId: A.org.id, clientId: client.id, caseId, title: "Êxito 30%", percent: "30" } })).id;
  });

  it("lista o alvará sem cobrança, com valor só quando há base; ignorar e voltar", async () => {
    let h = await moneyHunt(A.ctx);
    expect(h.rows).toMatchObject([{ caseId, kind: "alvara", value: "300.00", valueSource: "estimativa sobre o valor da causa", days: 0 }]);
    await ignoreHuntItem(A.ctx, caseId, "alvara", "Pago por fora");
    h = await moneyHunt(A.ctx);
    expect([h.rows.length, h.ignored.length]).toEqual([0, 1]);
    await restoreHuntItem(A.ctx, caseId, "alvara");
    expect((await moneyHunt(A.ctx)).rows).toHaveLength(1);
  });

  it("outro escritório, sem permissão e sigilo não veem nem alteram", async () => {
    expect((await moneyHunt(B.ctx)).rows).toHaveLength(0);
    await expect(ignoreHuntItem(B.ctx, caseId, "alvara", "xxx")).rejects.toBeInstanceOf(NotFoundError);
    await expect(createAcerto(B.ctx, input({ contractId: "", accountId: acc.id }))).rejects.toBeInstanceOf(NotFoundError);
    const lawyer = await addMember(A.org.id, "LAWYER", "acerto-law");
    await expect(createAcerto(lawyer.ctx, input())).rejects.toBeInstanceOf(ForbiddenError);
    const fin = await addMember(A.org.id, "FINANCE", "acerto-fin");
    const secret = await makeCase("Sigiloso", "Homologado o acordo", true);
    expect((await moneyHunt(A.ctx)).rows.map((r) => r.caseId)).toContain(secret);
    expect((await moneyHunt(fin.ctx)).rows.map((r) => r.caseId)).not.toContain(secret);
    await expect(createAcerto(fin.ctx, input({ caseId: secret, contractId: "" }))).rejects.toBeInstanceOf(ValidationError);
  });

  it("exige conferência e não deixa o líquido negativo; nada é gravado quando falha", async () => {
    await expect(createAcerto(A.ctx, input({ checked: false }))).rejects.toBeInstanceOf(ValidationError);
    await expect(createAcerto(A.ctx, input({ fee: "38.400,00" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(createAcerto(A.ctx, input({ accountId: crypto.randomUUID() }))).rejects.toThrow();
    expect(await db.journalEntry.count({ where: { organizationId: A.org.id, source: "THIRD_PARTY" } })).toBe(0);
    expect(await db.financeEntry.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("registra em centavos exatos, não duplica o êxito, repassa uma vez e gera os PDFs", async () => {
    const data = input({ gross: "38.400,01", expenses: [{ description: "Custas", amount: "199,99" }] });
    const { id } = await createAcerto(A.ctx, data);
    await expect(createAcerto(A.ctx, data)).rejects.toThrow();
    let [a] = await listAcertos(A.ctx);
    expect(a).toMatchObject({ gross: "38400.01", fee: "11520.00", net: "26680.02", status: "A_REPASSAR" });
    expect((await thirdPartyOverview(A.ctx)).total).toBe("26680.02");
    // o contrato já foi cobrado: não gera outro recebível
    await expect(triggerFeeContract(A.ctx, contractId, { base: "38400.01", dueDate: TODAY })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.financeEntry.count({ where: { organizationId: A.org.id, type: "FEE" } })).toBe(1);
    expect((await moneyHunt(A.ctx)).rows.map((r) => r.caseId)).not.toContain(caseId);

    await expect(acertoPdf(A.ctx, id, "recibo")).rejects.toBeInstanceOf(ValidationError);
    await expect(acertoPdf(B.ctx, id, "acerto")).rejects.toBeInstanceOf(NotFoundError);
    await expect(registerAcertoTransfer(B.ctx, id, TODAY)).rejects.toBeInstanceOf(NotFoundError);
    await registerAcertoTransfer(A.ctx, id, TODAY);
    await expect(registerAcertoTransfer(A.ctx, id, TODAY)).rejects.toBeInstanceOf(ConflictError);
    [a] = await listAcertos(A.ctx);
    expect(a!.status).toBe("REPASSADO");
    expect((await thirdPartyOverview(A.ctx))).toMatchObject({ total: "0.00", consistent: true });
    expect((await acertoPdf(A.ctx, id, "acerto")).bytes.length).toBeGreaterThan(500);
    expect((await acertoPdf(A.ctx, id, "recibo")).bytes.length).toBeGreaterThan(500);
    expect((await trialBalance(A.ctx, { from: TODAY, to: TODAY })).balanced).toBe(true);
    expect(await listAcertos(B.ctx)).toHaveLength(0);
  });

  it("êxito já acionado: a retenção só dá baixa no título, e o estorno desfaz a baixa sem apagar a cobrança", async () => {
    const other = await makeCase("Segundo", "Expedido alvará de levantamento");
    const k = await db.feeContract.create({ data: { organizationId: A.org.id, clientId: client.id, caseId: other, title: "Êxito fixo", fixedAmount: "500.00" } });
    const { entryId } = await triggerFeeContract(A.ctx, k.id, { dueDate: TODAY });
    expect((await acertoContext(A.ctx, client.id, other))!.contracts.find((c) => c.id === k.id)!.open).toBe("500.00");
    await expect(createAcerto(A.ctx, input({ caseId: other, contractId: k.id, gross: "1.000,00", fee: "600,00", expenses: [] }))).rejects.toBeInstanceOf(ValidationError);
    const { id } = await createAcerto(A.ctx, input({ caseId: other, contractId: k.id, gross: "1.000,00", fee: "500,00", expenses: [] }));
    expect(await db.financeEntry.findUnique({ where: { id: entryId }, select: { status: true } })).toEqual({ status: "PAID" });
    expect(await db.financeEntry.count({ where: { organizationId: A.org.id, caseId: other } })).toBe(1);

    const row = await db.feeSettlement.findUniqueOrThrow({ where: { id } });
    await thirdPartyReverse(A.ctx, row.feeJournalId!, "Lançado errado");
    expect(await db.financeEntry.findUnique({ where: { id: entryId }, select: { status: true } })).toEqual({ status: "OPEN" });
    expect((await listAcertos(A.ctx, id))[0]!.status).toBe("ESTORNADO");
  });
});
