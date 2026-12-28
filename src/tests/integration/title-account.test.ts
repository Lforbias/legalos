import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { createCase } from "@/server/services/case.service";
import { createClient } from "@/server/services/client.service";
import { __setFeeBaseForTests, createFeeCharge, handleFeeWebhook, saveFeeAsaasConfig, setFeeAsaasEnabled } from "@/server/services/fee-charge.service";
import { createAccount, createEntry, registerPayment, reversePayment } from "@/server/services/finance.service";
import { getTitleAccount, listUnappliedMoney, resolveUnappliedMoney } from "@/server/services/title-account.service";
import { startFakeAsaas } from "./fake-asaas";
import { addMember, makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const entry = (o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "500,00", issueDate: TODAY, dueDate: TODAY, accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o });

const fake = startFakeAsaas();
beforeAll(async () => {
  process.env.MFA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64"); // o CI não tem .env: a chave do Asaas é cifrada
  __setFeeBaseForTests(await fake.start());
});
afterAll(async () => { __setFeeBaseForTests(undefined); await fake.stop(); });

async function office(label: string) {
  const A = await makeOrgWithOwner(label);
  const acc = await createAccount(A.ctx, { name: "Itaú", kind: "CHECKING", initialBalance: "0,00", openingDate: TODAY });
  const client = await createClient(A.ctx, { type: "PERSON", status: "ACTIVE", name: "João Pereira Lima", tradeName: "", document: "529.982.247-25", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
  await saveFeeAsaasConfig(A.ctx, { apiKey: "chave-de-teste-asaas-1234567890", sandbox: true, accountId: acc.id });
  await setFeeAsaasEnabled(A.ctx, true);
  return { ...A, acc, client };
}

async function payWebhook(orgId: string, chargeId: string) {
  const ch = await db.feeCharge.findUniqueOrThrow({ where: { id: chargeId } });
  const cfg = await db.feeAsaasConfig.findUniqueOrThrow({ where: { organizationId: orgId } });
  return handleFeeWebhook(orgId, cfg.webhookToken, { payment: { id: ch.asaasPaymentId, status: "RECEIVED", paymentDate: TODAY } });
}

describe("conta do título", () => {
  it("mostra a história, pede para encerrar a cobrança que sobrou e põe o pagamento em dobro na fila", async () => {
    const A = await office("conta-a");
    const e = await createEntry(A.ctx, entry({ clientId: A.client.id }));
    const ch = await createFeeCharge(A.ctx, e.id, "PIX");
    await registerPayment(A.ctx, e.id, { amount: "500,00", paidOn: TODAY, accountId: A.acc.id, method: "Dinheiro", note: "" });

    const before = await getTitleAccount(A.ctx, e.id);
    expect(before).toMatchObject({ settled: true, openCharges: [{ id: ch.id, provider: "asaas" }] });
    expect((await db.feeCharge.findUniqueOrThrow({ where: { id: ch.id } })).status).toBe("PENDING"); // nada é cancelado sozinho
    expect(before.events.map((x) => x.title).join("|")).toMatch(/Título criado.*Pix Asaas gerado.*Baixa/);
    expect(before.events.some((x) => x.title === "Aviso à equipe")).toBe(true);
    expect(await listUnappliedMoney(A.ctx)).toEqual([]);

    await payWebhook(A.org.id, ch.id);
    const queue = await listUnappliedMoney(A.ctx);
    expect(queue).toMatchObject([{ key: `asaas:${ch.id}`, source: "Asaas", amount: "500.00" }]);
    expect((await getTitleAccount(A.ctx, e.id)).openCharges).toEqual([]);

    const reader = await addMember(A.org.id, "FINANCE", "conta-a-fin");
    const readOnly = { ...reader.ctx, permissions: new Set(["finance:read"]) } as typeof reader.ctx;
    await expect(resolveUnappliedMoney(readOnly, queue[0]!.key, "devolvido por Pix")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resolveUnappliedMoney(A.ctx, queue[0]!.key, "ok")).rejects.toBeInstanceOf(ValidationError);
    const B = await office("conta-b");
    expect(await listUnappliedMoney(B.ctx)).toEqual([]);
    await expect(resolveUnappliedMoney(B.ctx, queue[0]!.key, "devolvido por Pix")).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTitleAccount(B.ctx, e.id)).rejects.toBeInstanceOf(NotFoundError);

    await resolveUnappliedMoney(A.ctx, queue[0]!.key, "devolvido por Pix ao cliente");
    expect(await listUnappliedMoney(A.ctx)).toEqual([]);
    await expect(resolveUnappliedMoney(A.ctx, queue[0]!.key, "de novo não")).rejects.toThrow();
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "finance.unapplied_money_resolved" } })).toBe(1);
  });

  it("baixa automática estornada volta para a fila; baixa normal não entra", async () => {
    const A = await office("conta-est");
    const e = await createEntry(A.ctx, entry({ clientId: A.client.id }));
    const ch = await createFeeCharge(A.ctx, e.id, "PIX");
    await payWebhook(A.org.id, ch.id);
    expect(await listUnappliedMoney(A.ctx)).toEqual([]);
    const p = await db.financePayment.findFirstOrThrow({ where: { entryId: e.id } });
    await reversePayment(A.ctx, p.id, "lançado no título errado");
    expect(await listUnappliedMoney(A.ctx)).toMatchObject([{ amount: "500.00", reason: "A baixa deste recebimento foi estornada" }]);
  });

  it("Itaú: recebimento sem baixa entra com o valor que sobrou", async () => {
    const A = await office("conta-itau");
    const e = await createEntry(A.ctx, entry({ clientId: A.client.id }));
    const charge = await db.feePixCharge.create({ data: { organizationId: A.org.id, entryId: e.id, clientId: A.client.id, txid: `T${e.id.replace(/-/g, "")}`, kind: "COB", value: "500.00", status: "PAID", pixCopiaECola: "" } });
    const r = await db.feePixReceipt.create({ data: { organizationId: A.org.id, chargeId: charge.id, e2eId: `E${e.id}`, value: "120.50", paidAt: new Date(), source: "CHECK" } });
    expect(await listUnappliedMoney(A.ctx)).toMatchObject([{ key: `itau:${r.id}`, source: "Itaú", amount: "120.50" }]);
    expect((await getTitleAccount(A.ctx, e.id)).events.some((x) => x.detail === "sem baixa neste título")).toBe(true);
  });

  it("processo sigiloso: fora da equipe não vê a conta nem o item da fila", async () => {
    const A = await office("conta-sig");
    const fin = await addMember(A.org.id, "FINANCE", "conta-sig-fin");
    const secret = await createCase(A.ctx, { number: "", legacyNumber: "", title: "Caso reservado", area: "Cível", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE", phase: "", distributedAt: "", confidential: true, notes: "", responsibleId: "", clientId: A.client.id, clientRole: "PLAINTIFF" });
    const e = await createEntry(A.ctx, entry({ clientId: A.client.id, caseId: secret.id }));
    const ch = await createFeeCharge(A.ctx, e.id, "PIX");
    await registerPayment(A.ctx, e.id, { amount: "500,00", paidOn: TODAY, accountId: A.acc.id, method: "Dinheiro", note: "" });
    await payWebhook(A.org.id, ch.id);
    await expect(getTitleAccount(fin.ctx, e.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listUnappliedMoney(fin.ctx)).toEqual([]);
    await expect(resolveUnappliedMoney(fin.ctx, `asaas:${ch.id}`, "devolvido por Pix")).rejects.toBeInstanceOf(NotFoundError);
    expect(await listUnappliedMoney(A.ctx)).toHaveLength(1);
  });
});
