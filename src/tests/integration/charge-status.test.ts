import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { todayYmd } from "@/lib/dates/ymd";
import type { ClientInput } from "@/modules/clients/schemas";
import type { EntryInput } from "@/modules/finance/schemas";
import { createClient } from "@/server/services/client.service";
import { exportList } from "@/server/services/export.service";
import { chargeGeneratedMap, chargeIssuedMap } from "@/server/services/fee-charge-status.service";
import { createAccount, createEntry, listEntries, registerPayment } from "@/server/services/finance.service";
import { accountMonthCashflow } from "@/server/services/account-cashflow.service";
import { filterCashflowRows } from "@/lib/finance/cashflow-filters";
import { makeOrgWithOwner } from "./helpers";

const TODAY = todayYmd("America/Sao_Paulo");
const MONTH = TODAY.slice(0, 7);
const clientBase = (name: string): ClientInput => ({
  type: "PERSON", status: "ACTIVE", name, tradeName: "", document: "39053344705", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "",
});
const entry = (o: Partial<EntryInput> = {}): EntryInput => ({
  kind: "RECEIVABLE", type: "FEE", description: "Honorários", amount: "100,00", issueDate: TODAY, dueDate: TODAY,
  accountId: "", categoryId: "", costCenterId: "", clientId: "", caseId: "", counterparty: "", notes: "", installments: "1", ...o,
});

describe("fila de recebimentos sem cobrança gerada", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let B: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let client: { id: string };
  let acc: { id: string };

  beforeAll(async () => {
    A = await makeOrgWithOwner("cob-A");
    B = await makeOrgWithOwner("cob-B");
    client = await createClient(A.ctx, clientBase("Cliente Cobrança"));
    acc = await createAccount(A.ctx, { name: "Conta cobrança", kind: "CHECKING", initialBalance: "", openingDate: "" });
  });

  it("Pix pendente conta como gerada; expirado, cancelado e outro escritório não", async () => {
    const open = await createEntry(A.ctx, entry({ description: "Sem cobrança", clientId: client.id, accountId: acc.id }));
    const withPix = await createEntry(A.ctx, entry({ description: "Com Pix", clientId: client.id, accountId: acc.id }));
    const expired = await createEntry(A.ctx, entry({ description: "Pix expirado", clientId: client.id, accountId: acc.id }));
    const asaas = await createEntry(A.ctx, entry({ description: "Com Asaas", clientId: client.id, accountId: acc.id }));
    const payable = await createEntry(A.ctx, entry({ kind: "PAYABLE", type: "EXPENSE", description: "Aluguel", accountId: acc.id }));
    await createEntry(B.ctx, entry({ description: "Outro escritório" }));

    await db.feePixCharge.create({ data: { organizationId: A.org.id, entryId: withPix.id, clientId: client.id, txid: `T${randomUUID().replace(/-/g, "")}`, kind: "COB", value: "100.00", status: "PENDING", pixCopiaECola: "pix" } });
    await db.feePixCharge.create({ data: { organizationId: A.org.id, entryId: expired.id, clientId: client.id, txid: `T${randomUUID().replace(/-/g, "")}`, kind: "COB", value: "100.00", status: "PENDING", pixCopiaECola: "pix", expiresAt: new Date(Date.now() - 60_000) } });
    await db.feeCharge.create({ data: { organizationId: A.org.id, entryId: asaas.id, clientId: client.id, asaasPaymentId: `pay_${randomUUID()}`, billingType: "BOLETO", value: "100.00", dueDate: new Date(`${TODAY}T00:00:00Z`), status: "OVERDUE" } });

    const map = await chargeGeneratedMap(A.ctx, [open.id, withPix.id, expired.id, asaas.id, payable.id]);
    expect(map[open.id]).toBe(false);
    expect(map[withPix.id]).toBe(true);
    expect(map[expired.id]).toBe(false);
    expect(map[asaas.id]).toBe(true);
    expect(map[payable.id]).toBe(false);

    const missing = await listEntries(A.ctx, { kind: "RECEIVABLE", cobranca: "sem" });
    expect(missing.items.map((i) => i.description).sort()).toEqual(["Pix expirado", "Sem cobrança"]);
    expect(missing.items.every((i) => i.chargeGenerated === false)).toBe(true);

    const generated = await listEntries(A.ctx, { kind: "RECEIVABLE", cobranca: "gerada" });
    expect(generated.items.map((i) => i.description).sort()).toEqual(["Com Asaas", "Com Pix"]);

    const other = await listEntries(B.ctx, { cobranca: "gerada", status: "todos" });
    expect(other.total).toBe(0);

    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === withPix.id)?.chargeGenerated).toBe(true);
    expect(flow.rows.find((r) => r.id === open.id)?.chargeGenerated).toBe(false);
    expect(filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "sem" }, TODAY).map((r) => r.description).sort()).toEqual(["Pix expirado", "Sem cobrança"]);
    expect(filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "gerada" }, TODAY).map((r) => r.description).sort()).toEqual(["Com Asaas", "Com Pix"]);
  });

  it("no fluxo de caixa, Pix pago continua como cobrança gerada depois da baixa", async () => {
    const paid = await createEntry(A.ctx, entry({ description: "Pix pago", clientId: client.id, accountId: acc.id }));
    await db.feePixCharge.create({ data: { organizationId: A.org.id, entryId: paid.id, clientId: client.id, txid: `T${randomUUID().replace(/-/g, "")}`, kind: "COB", value: "100.00", status: "PENDING", pixCopiaECola: "pix" } });
    await registerPayment(A.ctx, paid.id, { amount: "100,00", paidOn: TODAY, accountId: acc.id, method: "PIX", note: "" });
    await db.feePixCharge.updateMany({ where: { entryId: paid.id }, data: { status: "PAID", paidAt: new Date(), paidValue: "100.00" } });

    expect((await chargeGeneratedMap(A.ctx, [paid.id]))[paid.id]).toBe(false);
    expect((await chargeIssuedMap(A.ctx, [paid.id]))[paid.id]).toBe(true);

    const flow = await accountMonthCashflow(A.ctx, acc.id, MONTH, false);
    expect(flow.rows.find((r) => r.id === paid.id)?.status).toBe("PAID");
    expect(flow.rows.find((r) => r.id === paid.id)?.chargeGenerated).toBe(true);
    expect(filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "gerada" }, TODAY).some((r) => r.id === paid.id)).toBe(true);
    expect(filterCashflowRows(flow.rows, { status: "todos", reconcile: "todos", clientId: "", supplier: "", charge: "sem" }, TODAY).some((r) => r.id === paid.id)).toBe(false);

    const listed = await listEntries(A.ctx, { cobranca: "gerada", status: "todos" });
    expect(listed.items.some((i) => i.id === paid.id)).toBe(false);
  });

  it("boleto externo conta como gerada; link de boleto Asaas cancelado não; CSV acompanha a tela", async () => {
    const C = await makeOrgWithOwner("cob-C");
    const cli = await createClient(C.ctx, clientBase("Cliente Boleto"));
    const make = (description: string) => createEntry(C.ctx, entry({ description, clientId: cli.id }));
    const code = await make("Linha digitável");
    const link = await make("Link externo");
    const dead = await make("Asaas cancelado");
    const redone = await make("Cancelado com linha nova");
    const vencido = await make("Pix vencido");
    const paid = await make("Pago com boleto");
    await make("Nada");

    await db.financeEntry.update({ where: { id: code.id }, data: { boletoCode: "1".repeat(47) } });
    await db.financeEntry.update({ where: { id: link.id }, data: { boletoUrl: "https://banco.example/boleto/1" } });
    for (const [e, extra] of [[dead, {}], [redone, { boletoCode: "2".repeat(47) }]] as const) {
      const url = `https://sandbox.asaas.com/b/${randomUUID()}`;
      await db.financeEntry.update({ where: { id: e.id }, data: { boletoUrl: url, ...extra } });
      await db.feeCharge.create({ data: { organizationId: C.org.id, entryId: e.id, clientId: cli.id, asaasPaymentId: `pay_${randomUUID()}`, billingType: "BOLETO", value: "100.00", dueDate: new Date(`${TODAY}T00:00:00Z`), status: "CANCELED", boletoUrl: url } });
    }
    await db.feePixCharge.create({ data: { organizationId: C.org.id, entryId: vencido.id, clientId: cli.id, txid: `T${randomUUID().replace(/-/g, "")}`, kind: "COB", value: "100.00", status: "PENDING", pixCopiaECola: "pix", expiresAt: new Date(Date.now() - 60_000) } });
    await db.financeEntry.update({ where: { id: paid.id }, data: { boletoCode: "3".repeat(47), status: "PAID", paidAmount: "100.00" } });

    const names = async (cobranca: string) => (await listEntries(C.ctx, { cobranca, status: "todos" })).items.map((i) => i.description).sort();
    const generated = ["Cancelado com linha nova", "Link externo", "Linha digitável"].sort();
    const missing = ["Asaas cancelado", "Nada", "Pix vencido"].sort();
    expect(await names("gerada")).toEqual(generated);
    expect(await names("sem")).toEqual(missing);

    const all = await listEntries(C.ctx, { status: "todos" });
    expect(all.items.filter((i) => i.pixExpired).map((i) => i.description)).toEqual(["Pix vencido"]);

    const csv = async (cobranca?: string) => {
      const t = await exportList(C.ctx, "lancamentos", new URLSearchParams({ status: "todos", ...(cobranca ? { cobranca } : {}) }));
      const col = t.headers.indexOf("Cobrança");
      return Object.fromEntries(t.rows.map((r) => [r[0] as string, r[col]]));
    };
    expect(Object.keys(await csv("gerada")).sort()).toEqual(generated);
    expect(Object.keys(await csv("sem")).sort()).toEqual(missing);
    const full = await csv();
    expect(full["Link externo"]).toBe("Cobrança gerada");
    expect(full["Asaas cancelado"]).toBe("Sem cobrança");
    expect(full["Pix vencido"]).toBe("Pix vencido");
    expect(full["Pago com boleto"]).toBe("");
  });
});
