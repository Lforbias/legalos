import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isValidBarcode, isValidLine } from "@/lib/boleto/febraban";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { createClient } from "@/server/services/client.service";
import { createAccount, createEntry } from "@/server/services/finance.service";
import { createBolecodeCharge, getBolecodeForPrint, getBolecodeStatus, saveBolecodeConfig, setBolecodeEnabled, testBolecode } from "@/server/services/fee-bolecode-itau.service";
import { cancelPixCharge, checkPixCharge, handleItauPixWebhook, listPixCharges, reconcileItauPix, saveItauPixConfig, __setItauPixCaForTests } from "@/server/services/fee-pix-itau.service";
import { addMember, makeOrgWithOwner } from "./helpers";
import { startFakeItauPix } from "./fake-itau-pix";

const TODAY = todayYmd("America/Sao_Paulo");
const person = (name: string, o: Record<string, string> = {}) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document: "529.982.247-25", email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "01310-100", addressStreet: "Avenida Paulista", addressNumber: "1000", addressComplement: "ap. 12", addressDistrict: "Bela Vista", addressCity: "São Paulo", addressState: "SP", ...o });
const entry = (clientId: string, o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorários contratuais", amount: "1.250,00", issueDate: TODAY, dueDate: addDays(TODAY, 10), accountId: "", categoryId: "", costCenterId: "", clientId, caseId: "", counterparty: "", notes: "", installments: "1", ...o });

describe("Boleto Itaú com Pix (bolecode) — Itaú simulado com mTLS, SÓ nos testes", () => {
  const fake = startFakeItauPix();
  let urls: Awaited<ReturnType<typeof fake.start>>;
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let fin: Awaited<ReturnType<typeof addMember>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  let client: { id: string };
  let incomplete: { id: string };
  let token = "";
  const newEntry = async (o: Record<string, unknown> = {}) => await createEntry(fin.ctx, entry(client.id, o));
  const cfg = (o: Record<string, unknown> = {}) => ({ agency: "1500", account: "12345", dac: "6", wallet: "109", finePct: 2, interestPct: 1, bolecodeUrl: urls.bolecodeUrl, queryUrl: urls.queryUrl, cashUrl: urls.cashUrl, ...o });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    process.env.PIX_WEBHOOK_BASE_URL = "https://legalos.test";
    urls = await fake.start();
    __setItauPixCaForTests(fake.ca);
    A = await makeOrgWithOwner("bolc-a");
    fin = await addMember(A.org.id, "FINANCE", "bolc-fin");
    lawyer = await addMember(A.org.id, "LAWYER", "bolc-law");
    acc = await createAccount(fin.ctx, { name: "Itaú PJ", kind: "CHECKING", initialBalance: "", openingDate: "" });
    client = await createClient(A.ctx, person("José da Conceição Ávila"));
    incomplete = await createClient(A.ctx, person("Cliente sem endereço", { addressStreet: "", addressZip: "", document: "" }));
  });
  afterAll(async () => {
    __setItauPixCaForTests(undefined);
    delete process.env.PIX_WEBHOOK_BASE_URL;
    await fake.stop();
  });

  it("configuração: exige o Pix Itaú antes, valida conta, multa e juros; só quem administra o financeiro", async () => {
    await expect(saveBolecodeConfig(fin.ctx, cfg())).rejects.toThrow(/Pix Itaú/);
    await saveItauPixConfig(fin.ctx, { clientId: fake.creds.clientId, clientSecret: fake.creds.clientSecret, pixKey: "12345678000199", sandbox: false, accountId: acc.id, tokenUrl: urls.tokenUrl, apiUrl: urls.apiUrl, certPem: fake.client.cert, keyPem: fake.client.key });
    token = (await db.feeItauPixConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } })).webhookToken;
    await expect(saveBolecodeConfig(lawyer.ctx, cfg())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveBolecodeConfig(fin.ctx, cfg({ agency: "150" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(saveBolecodeConfig(fin.ctx, cfg({ finePct: 3 }))).rejects.toThrow(/2%/);
    await expect(saveBolecodeConfig(fin.ctx, cfg({ interestPct: 1.5 }))).rejects.toThrow(/1%/);
    await saveBolecodeConfig(fin.ctx, cfg());
    const st = await getBolecodeStatus(fin.ctx);
    expect(st).toMatchObject({ agency: "1500", account: "0012345", dac: "6", wallet: "109", enabled: false, nextNumber: 1 });
  });

  it("só liga depois da simulação no Itaú, que não registra boleto", async () => {
    await expect(setBolecodeEnabled(fin.ctx, true)).rejects.toThrow(/teste/);
    await testBolecode(fin.ctx);
    const req = fake.requests.findLast((r) => r.path === "/bolecode/v2/boletos_pix")!;
    expect((req.body as { etapa_processo_boleto: string }).etapa_processo_boleto).toBe("simulacao");
    expect(req.clientCn).toContain("ESCRITORIO TESTE");
    expect(fake.boletos.size).toBe(0);
    await setBolecodeEnabled(fin.ctx, true);
    expect((await getBolecodeStatus(fin.ctx)).enabled).toBe(true);
  });

  it("cliente sem CPF ou endereço: diz o que falta e não chama o Itaú", async () => {
    const e = await createEntry(fin.ctx, entry(incomplete.id));
    const before = fake.requests.length;
    await expect(createBolecodeCharge(fin.ctx, e.id)).rejects.toThrow(/CPF ou CNPJ, rua, CEP/);
    expect(fake.requests.length).toBe(before);
  });

  it("gera o boleto com Pix: corpo no formato do Itaú, linha digitável válida e um boleto aberto por lançamento", async () => {
    const e = await newEntry();
    const r = await createBolecodeCharge(fin.ctx, e.id);
    expect(r.ourNumber).toBe("00000001");
    const body = fake.requests.findLast((x) => x.path === "/bolecode/v2/boletos_pix")!.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- corpo livre do Itaú
    expect(body.etapa_processo_boleto).toBe("efetivacao");
    expect(body.beneficiario.id_beneficiario).toBe("150000123456");
    expect(body.dado_boleto.valor_total_titulo).toBe("00000000000125000");
    expect(body.dado_boleto.pagador.pessoa.nome_pessoa).toBe("Jose da Conceicao Avila");
    expect(body.dado_boleto.pagador.pessoa.tipo_pessoa).toEqual({ codigo_tipo_pessoa: "F", numero_cadastro_pessoa_fisica: "52998224725" });
    expect(body.dado_boleto.pagador.endereco).toMatchObject({ nome_cidade: "Sao Paulo", sigla_UF: "SP", numero_CEP: "01310100" });
    expect(body.dado_boleto.multa.percentual_multa).toBe("000000200000");
    expect(body.dado_boleto.juros.percentual_juros).toBe("000000100000");
    expect(body.dados_qrcode.chave).toBe("12345678000199");

    const [row] = await listPixCharges(fin.ctx, e.id);
    expect(row).toMatchObject({ kind: "BOLECODE", status: "PENDING", boletoOurNumber: "00000001" });
    expect(isValidLine(row!.boletoLine!)).toBe(true);
    expect(row!.pixCopiaECola).toMatch(/^000201/);
    expect(row!.qrDataUrl).toMatch(/^data:image\/png/);
    await expect(createBolecodeCharge(fin.ctx, e.id)).rejects.toBeInstanceOf(ConflictError);

    const print = await getBolecodeForPrint(fin.ctx, row!.id);
    expect(isValidBarcode(print.barcode)).toBe(true);
    expect(print.beneficiary).toMatchObject({ agency: "1500", account: "12345-6", wallet: "109" });
  });

  it("pago pelo QR Pix: o aviso do Itaú dá a baixa na hora, com forma de pagamento Pix", async () => {
    const e = await newEntry();
    await createBolecodeCharge(fin.ctx, e.id);
    const ch = await db.feePixCharge.findFirstOrThrow({ where: { entryId: e.id, kind: "BOLECODE" } });
    const { webhookBody } = fake.pay(ch.txid);
    expect(await handleItauPixWebhook(A.org.id, token, webhookBody)).toMatchObject({ status: "ok", paid: 1 });
    const after = await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } });
    expect(after.status).toBe("PAID");
    const pays = await db.financePayment.findMany({ where: { entryId: e.id } });
    expect(pays).toHaveLength(1);
    expect(pays[0]!.method).toBe("PIX");
    expect(pays[0]!.note).toContain("Pix do boleto");
  });

  it("pago pelo código de barras: a conferência periódica dá a baixa uma vez só, como boleto", async () => {
    const e = await newEntry();
    const { ourNumber } = await createBolecodeCharge(fin.ctx, e.id);
    fake.payBoleto(ourNumber);
    const rep = await reconcileItauPix({ organizationId: A.org.id, olderThanMs: 0 });
    expect(rep.paid).toBeGreaterThanOrEqual(1);
    await reconcileItauPix({ organizationId: A.org.id, olderThanMs: 0 });
    const pays = await db.financePayment.findMany({ where: { entryId: e.id } });
    expect(pays).toHaveLength(1);
    expect(pays[0]!.method).toBe("BOLETO");
    expect(String(pays[0]!.amount)).toBe("1250");
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("PAID");
  });

  it("cancelar dá baixa do boleto no Itaú; boleto já pago não é cancelado, ganha a baixa", async () => {
    const e = await newEntry();
    const { id, ourNumber } = await createBolecodeCharge(fin.ctx, e.id);
    await cancelPixCharge(fin.ctx, id);
    expect(fake.boletos.get(ourNumber)!.status).toBe("BAIXADO");
    expect((await db.feePixCharge.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELED");

    const e2 = await newEntry();
    const b2 = await createBolecodeCharge(fin.ctx, e2.id);
    fake.payBoleto(b2.ourNumber);
    await expect(cancelPixCharge(fin.ctx, b2.id)).rejects.toThrow(/já foi pago/);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e2.id } })).status).toBe("PAID");
    expect(await checkPixCharge(fin.ctx, b2.id)).toEqual({ status: "PAID" });
  });

  it("Itaú recusa: mostra o motivo e libera o lançamento; nosso número nunca se repete", async () => {
    const e = await newEntry();
    fake.bstate.createMode = "reject";
    await expect(createBolecodeCharge(fin.ctx, e.id)).rejects.toThrow(/beneficiario nao encontrado|Dados inválidos/);
    fake.bstate.createMode = "ok";
    expect(await db.feePixCharge.count({ where: { entryId: e.id } })).toBe(0);
    const r = await createBolecodeCharge(fin.ctx, e.id);
    const all = await db.feePixCharge.findMany({ where: { organizationId: A.org.id, kind: "BOLECODE" }, select: { boletoOurNumber: true } });
    expect(new Set(all.map((x) => x.boletoOurNumber)).size).toBe(all.length);
    expect(Number(r.ourNumber)).toBeGreaterThan(5);
    await expect(saveBolecodeConfig(fin.ctx, cfg({ nextNumber: 2 }))).rejects.toThrow(/não pode voltar/);
  });

  it("Itaú aceita mas ainda não devolve a linha: a conferência completa o boleto depois", async () => {
    const e = await newEntry();
    fake.bstate.createMode = "no-line";
    await expect(createBolecodeCharge(fin.ctx, e.id)).rejects.toThrow(/ainda não devolveu/);
    fake.bstate.createMode = "ok";
    const ch = await db.feePixCharge.findFirstOrThrow({ where: { entryId: e.id } });
    expect(ch.status).toBe("CREATING");
    expect(await listPixCharges(fin.ctx, e.id)).toHaveLength(0);
    await reconcileItauPix({ organizationId: A.org.id, now: new Date(Date.now() + 11 * 60_000) });
    const after = await db.feePixCharge.findUniqueOrThrow({ where: { id: ch.id } });
    expect(after.status).toBe("PENDING");
    expect(isValidLine(after.boletoLine!)).toBe(true);
  });
});
