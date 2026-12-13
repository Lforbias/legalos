import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { __clearItauTokenCache } from "@/lib/pix/itau";
import { POST as webhookRoute } from "@/app/api/webhooks/pix-itau/[orgId]/[token]/[[...rest]]/route";
import { createClient } from "@/server/services/client.service";
import { createAccount, createEntry } from "@/server/services/finance.service";
import { cancelPixCharge, checkPixCharge, pixQuickChargeInfo, createPixCharge, getItauPixStatus, handleItauPixWebhook, listPixCharges, PixWebhookAuthError, reconcileItauPix, registerItauPixWebhook, saveItauPixConfig, setItauPixEnabled, setItauPixExpiration, testItauPix, __setItauPixCaForTests } from "@/server/services/fee-pix-itau.service";
import { addMember, makeOrgWithOwner } from "./helpers";
import { startFakeItauPix } from "./fake-itau-pix";

const TODAY = todayYmd("America/Sao_Paulo");
const clientBase = (name: string, document: string) => ({ type: "PERSON" as const, status: "ACTIVE" as const, name, tradeName: "", document, email: "", phone: "", birthDate: "", tags: "", notes: "", addressZip: "", addressStreet: "", addressNumber: "", addressComplement: "", addressDistrict: "", addressCity: "", addressState: "" });
const entry = (clientId: string, o: Record<string, unknown> = {}) => ({ kind: "RECEIVABLE", type: "FEE", description: "Honorários contratuais", amount: "1.000,00", issueDate: TODAY, dueDate: addDays(TODAY, 10), accountId: "", categoryId: "", costCenterId: "", clientId, caseId: "", counterparty: "", notes: "", installments: "1", ...o });

describe("Pix Itaú — cobrança de honorários e baixa automática (Itaú simulado com mTLS, SÓ nos testes)", () => {
  const fake = startFakeItauPix();
  let urls: { tokenUrl: string; apiUrl: string };
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let fin: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  let client: { id: string };
  let noDoc: { id: string };
  let token = "";
  const PIX_KEY = "12345678000199";

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    process.env.PIX_WEBHOOK_BASE_URL = "https://legalos.test";
    urls = await fake.start();
    __setItauPixCaForTests(fake.ca);
    A = await makeOrgWithOwner("pixi-a");
    lawyer = await addMember(A.org.id, "LAWYER", "pixi-law");
    fin = await addMember(A.org.id, "FINANCE", "pixi-fin");
    acc = await createAccount(fin.ctx, { name: "Itaú PJ", kind: "CHECKING", initialBalance: "", openingDate: "" });
    client = await createClient(A.ctx, clientBase("Cliente Pix Itaú", "529.982.247-25"));
    noDoc = await createClient(A.ctx, clientBase("Cliente sem CPF", ""));
  });
  afterAll(async () => {
    __setItauPixCaForTests(undefined);
    delete process.env.PIX_WEBHOOK_BASE_URL;
    await fake.stop();
  });

  const base = () => ({ clientId: fake.creds.clientId, clientSecret: fake.creds.clientSecret, pixKey: PIX_KEY, sandbox: false, accountId: acc.id, tokenUrl: urls.tokenUrl, apiUrl: urls.apiUrl });

  it("configuração: só quem administra o financeiro; produção exige certificado; par .crt/.key precisa casar", async () => {
    await expect(saveItauPixConfig(lawyer.ctx, { ...base(), certPem: fake.client.cert, keyPem: fake.client.key })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveItauPixConfig(fin.ctx, base())).rejects.toThrow(/certificado/);
    await expect(saveItauPixConfig(fin.ctx, { ...base(), certPem: fake.client.cert, keyPem: fake.stranger.key })).rejects.toThrow(/não corresponde/);
    await expect(saveItauPixConfig(fin.ctx, { ...base(), certPem: "lixo", keyPem: fake.client.key })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveItauPixConfig(fin.ctx, { ...base(), pixKey: "chave com espaço", certPem: fake.client.cert, keyPem: fake.client.key })).rejects.toThrow(/Chave Pix/);
    await expect(saveItauPixConfig(fin.ctx, { ...base(), apiUrl: "http://inseguro.test", certPem: fake.client.cert, keyPem: fake.client.key })).rejects.toBeInstanceOf(ValidationError);
  });

  it("guarda tudo cifrado no cofre, nunca devolve segredos e nasce desligado", async () => {
    await saveItauPixConfig(fin.ctx, { ...base(), certPem: fake.client.cert, keyPem: fake.client.key });
    const row = await db.feeItauPixConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } });
    const all = JSON.stringify(row);
    for (const secret of [fake.creds.clientId, fake.creds.clientSecret, "BEGIN CERTIFICATE", "PRIVATE KEY"]) expect(all).not.toContain(secret);
    expect(row.enabled).toBe(false);
    expect(row.certSubject).toContain("ESCRITORIO TESTE");
    token = row.webhookToken;
    const st = await getItauPixStatus(fin.ctx);
    expect(JSON.stringify(st)).not.toContain(fake.creds.clientSecret);
    expect(st.clientIdHint).toBe("clie…0001");
    expect(st.webhookUrl).toBe(`https://legalos.test/api/webhooks/pix-itau/${A.org.id}/${token}`);
  });

  it("testa a conexão com OAuth2 + mTLS; certificado que o Itaú não emitiu é recusado na conexão", async () => {
    expect(await testItauPix(fin.ctx)).toEqual({ ok: true, webhookRegistered: false });
    const tokenReq = fake.requests.find((r) => r.path === "/token")!;
    expect(tokenReq.clientCn).toContain("ESCRITORIO TESTE");
    expect(fake.requests.at(-1)!.apikey).toBeUndefined(); // GET /webhook vai sem x-itau-apikey, como na collection

    // troca para um certificado autoassinado: o handshake mTLS falha
    await saveItauPixConfig(fin.ctx, { ...base(), clientId: undefined, clientSecret: undefined, certPem: fake.stranger.cert, keyPem: fake.stranger.key });
    __clearItauTokenCache();
    await expect(testItauPix(fin.ctx)).rejects.toThrow(/mTLS|conexão segura|Falha de comunicação/);
    await saveItauPixConfig(fin.ctx, { ...base(), clientId: undefined, clientSecret: undefined, certPem: fake.client.cert, keyPem: fake.client.key });

    // client_secret errado
    await saveItauPixConfig(fin.ctx, { ...base(), clientSecret: "segredo-errado-000", certPem: undefined, keyPem: undefined });
    __clearItauTokenCache();
    await expect(testItauPix(fin.ctx)).rejects.toThrow(/recusou as credenciais/);
    await saveItauPixConfig(fin.ctx, base());
  });

  it("registro do webhook com timeout do Itaú: explica o mTLS; se o Itaú salvou mesmo assim, considera registrado", async () => {
    fake.state.webhookPut = "unavailable";
    await expect(registerItauPixWebhook(fin.ctx)).rejects.toThrow(/Serviço indisponível \(código 503 do Itaú\)/);
    fake.state.webhookPut = "timeout";
    await expect(registerItauPixWebhook(fin.ctx)).rejects.toThrow(/mTLS/);
    expect((await db.feeItauPixConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } })).webhookRegisteredAt).toBeNull();
    fake.state.webhookPut = "timeout-but-saved";
    await registerItauPixWebhook(fin.ctx);
    expect((await db.feeItauPixConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } })).webhookRegisteredAt).not.toBeNull();
    fake.state.webhookPut = "ok";
    // "Testar conexão" acompanha o que o Itaú diz
    fake.webhooks.delete(PIX_KEY);
    expect((await testItauPix(fin.ctx)).webhookRegistered).toBe(false);
    expect((await db.feeItauPixConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } })).webhookRegisteredAt).toBeNull();
  });

  it("registra o webhook na chave Pix e só cobra depois de ligar", async () => {
    await registerItauPixWebhook(fin.ctx);
    // como na collection Postman do escritório: webhook sem x-itau-apikey/correlationID; cobranças continuam com eles
    const put = fake.requests.filter((r) => r.method === "PUT" && r.path.includes("/webhook/")).at(-1)!;
    expect(put.apikey).toBeUndefined();
    expect(put.auth).toMatch(/^Bearer /);
    expect(fake.webhooks.get(PIX_KEY)).toBe(`https://legalos.test/api/webhooks/pix-itau/${A.org.id}/${token}`);
    expect((await testItauPix(fin.ctx)).webhookRegistered).toBe(true);
    const e = await createEntry(fin.ctx, entry(client.id));
    await expect(createPixCharge(fin.ctx, e.id, "COB")).rejects.toThrow(/desligada/);
    await setItauPixEnabled(fin.ctx, true);
  });

  it("Gerar Pix (cob): valor do saldo, chave do escritório, QR Code e Copia e Cola; recusa segundo Pix em aberto", async () => {
    const e = await createEntry(fin.ctx, entry(client.id, { amount: "1.234,56" }));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    const cob = fake.cobs.get(ch.txid)!;
    expect(cob.kind).toBe("cob");
    expect(fake.requests.find((r) => r.method === "PUT" && r.path.endsWith(`/cob/${ch.txid}`))!.apikey).toBe(fake.creds.clientId);
    expect(cob.body).toMatchObject({ valor: { original: "1234.56" }, chave: PIX_KEY, devedor: { cpf: "52998224725", nome: "Cliente Pix Itaú" } });
    const rows = await listPixCharges(fin.ctx, e.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "PENDING", value: "1234.56", kind: "COB" });
    expect(rows[0]!.pixCopiaECola).toMatch(/^000201/);
    expect(rows[0]!.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    await expect(createPixCharge(fin.ctx, e.id, "COB")).rejects.toBeInstanceOf(ConflictError);
    const log = await db.auditLog.findFirst({ where: { organizationId: A.org.id, action: "finance.pix_itau_charge_create", resourceId: e.id } });
    expect(log).not.toBeNull();
  });

  it("prazo do Pix definido no painel: vale para os próximos Pix; fora de 10 min a 30 dias é recusado", async () => {
    expect((await getItauPixStatus(A.ctx)).cobExpirationS).toBe(7 * 86400);
    await expect(setItauPixExpiration(A.ctx, 5 * 60)).rejects.toBeInstanceOf(ValidationError);
    await expect(setItauPixExpiration(A.ctx, 31 * 86400)).rejects.toBeInstanceOf(ValidationError);
    await setItauPixExpiration(A.ctx, 2 * 3600);
    expect((await getItauPixStatus(A.ctx)).cobExpirationS).toBe(7200);
    const e = await createEntry(fin.ctx, entry(client.id, { amount: "50,00" }));
    const before = Date.now();
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    expect(fake.cobs.get(ch.txid)!.body).toMatchObject({ calendario: { expiracao: 7200 } });
    const exp = new Date((await listPixCharges(fin.ctx, e.id))[0]!.expiresAt!).getTime();
    expect(exp).toBeGreaterThan(before + 7200_000 - 60_000);
    expect(exp).toBeLessThan(before + 7200_000 + 60_000);
    const log = await db.auditLog.findFirst({ where: { organizationId: A.org.id, action: "finance.pix_itau_expiration" } });
    expect(log?.metadata).toMatchObject({ seconds: 7200 });
    await setItauPixExpiration(A.ctx, 7 * 86400);
  });

  it("Pix com vencimento (cobv) usa a data do lançamento e exige CPF/CNPJ; sem Copia e Cola na resposta busca o QR do Itaú", async () => {
    const e = await createEntry(fin.ctx, entry(client.id, { dueDate: addDays(TODAY, 15) }));
    fake.state.omitCopiaECola = true;
    const ch = await createPixCharge(fin.ctx, e.id, "COBV");
    fake.state.omitCopiaECola = false;
    expect(fake.cobs.get(ch.txid)!.body).toMatchObject({ calendario: { dataDeVencimento: addDays(TODAY, 15), validadeAposVencimento: 30 } });
    expect((await listPixCharges(fin.ctx, e.id))[0]!.pixCopiaECola).toMatch(/^000201/);
    const e2 = await createEntry(fin.ctx, entry(noDoc.id));
    await expect(createPixCharge(fin.ctx, e2.id, "COBV")).rejects.toThrow(/CPF ou CNPJ/);
  });

  it("erro do Itaú ao criar não deixa reserva presa", async () => {
    const e = await createEntry(fin.ctx, entry(client.id));
    fake.state.down = true;
    await expect(createPixCharge(fin.ctx, e.id, "COB")).rejects.toThrow(/indisponível|tente mais tarde/);
    fake.state.down = false;
    expect(await db.feePixCharge.count({ where: { entryId: e.id } })).toBe(0);
    await createPixCharge(fin.ctx, e.id, "COB"); // agora funciona
  });

  it("webhook: segredo errado é recusado; aviso forjado (Pix que não existe no Itaú) não dá baixa", async () => {
    await expect(handleItauPixWebhook(A.org.id, "0".repeat(48), { pix: [] })).rejects.toBeInstanceOf(PixWebhookAuthError);
    const e = await createEntry(fin.ctx, entry(client.id));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    const forged = { pix: [{ endToEndId: "E00000000202612101234FORJADO01", txid: ch.txid, valor: "1000.00", horario: new Date().toISOString() }] };
    expect(await handleItauPixWebhook(A.org.id, token, forged)).toMatchObject({ paid: 0, ignored: 1 });
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("OPEN");
  });

  it("webhook verdadeiro: confere na API do Itaú, dá baixa com auditoria; repetido ou simultâneo não baixa duas vezes", async () => {
    const e = await createEntry(fin.ctx, entry(client.id, { amount: "500,00" }));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    const { e2e, webhookBody } = fake.pay(ch.txid);
    // valor adulterado no corpo do aviso é ignorado: vale o que a API do Itaú responde
    const tampered = { pix: [{ ...webhookBody.pix[0]!, valor: "1.00" }] };
    const [r1, r2] = await Promise.all([handleItauPixWebhook(A.org.id, token, tampered), handleItauPixWebhook(A.org.id, token, webhookBody)]);
    expect(r1.paid + r2.paid).toBe(1);
    expect(await handleItauPixWebhook(A.org.id, token, webhookBody)).toMatchObject({ paid: 0, ignored: 1 });
    const after = await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } });
    expect(after.status).toBe("PAID");
    expect(after.paidAmount.toString()).toBe("500");
    const pays = await db.financePayment.findMany({ where: { entryId: e.id } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ method: "PIX", accountId: acc.id });
    expect(pays[0]!.note).toContain(e2e);
    expect(await db.feePixReceipt.count({ where: { e2eId: e2e } })).toBe(1);
    expect((await listPixCharges(fin.ctx, e.id))[0]).toMatchObject({ status: "PAID", paidValue: "500.00" });
    expect(await db.auditLog.count({ where: { organizationId: A.org.id, action: "finance.pix_itau_paid", resourceId: e.id } })).toBe(1);
  });

  it("rota HTTP do webhook (caminho com /pix do padrão Bacen) e trava opcional do mTLS no proxy", async () => {
    const e = await createEntry(fin.ctx, entry(client.id, { amount: "80,00" }));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    const { webhookBody } = fake.pay(ch.txid);
    const req = (rest: string[] | undefined, headers: Record<string, string> = {}, tok = token) =>
      webhookRoute(new Request("https://legalos.test/x", { method: "POST", body: JSON.stringify(webhookBody), headers }), { params: Promise.resolve({ orgId: A.org.id, token: tok, rest }) });
    expect((await req(["outra"])).status).toBe(404);
    expect((await req(["pix"], {}, "f".repeat(48))).status).toBe(401);
    process.env.PIX_WEBHOOK_MTLS_SECRET = "segredo-do-proxy-com-mtls-0001";
    expect((await req(["pix"])).status).toBe(401);
    const ok = await req(["pix"], { "x-legalos-pix-mtls": "segredo-do-proxy-com-mtls-0001" });
    delete process.env.PIX_WEBHOOK_MTLS_SECRET;
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, paid: 1 });
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("PAID");
  });

  it("conferência periódica: baixa o que o webhook perdeu e marca Pix vencido", async () => {
    const e1 = await createEntry(fin.ctx, entry(client.id, { amount: "300,00" }));
    const paidLost = await createPixCharge(fin.ctx, e1.id, "COB");
    fake.pay(paidLost.txid); // nenhum webhook chega
    const e2 = await createEntry(fin.ctx, entry(client.id));
    const old = await createPixCharge(fin.ctx, e2.id, "COB");
    await db.feePixCharge.update({ where: { txid: old.txid }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const r = await reconcileItauPix({ organizationId: A.org.id, olderThanMs: 0 });
    expect(r.paid).toBeGreaterThanOrEqual(1);
    expect(r.errors).toBe(0);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e1.id } })).status).toBe("PAID");
    expect((await db.feePixCharge.findUniqueOrThrow({ where: { txid: old.txid } })).status).toBe("EXPIRED");
    expect((await db.feePixReceipt.findFirstOrThrow({ where: { charge: { txid: paidLost.txid } } })).source).toBe("RECONCILE");
    // rodar de novo não duplica
    await reconcileItauPix({ organizationId: A.org.id, olderThanMs: 0 });
    expect(await db.financePayment.count({ where: { entryId: e1.id } })).toBe(1);
  });

  it("cancelar: remove no Itaú; se o cliente já pagou, dá a baixa em vez de cancelar; 'conferir agora' baixa", async () => {
    const e = await createEntry(fin.ctx, entry(client.id));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    const id = (await db.feePixCharge.findUniqueOrThrow({ where: { txid: ch.txid } })).id;
    await cancelPixCharge(fin.ctx, id);
    expect(fake.cobs.get(ch.txid)!.status).toBe("REMOVIDA_PELO_USUARIO_RECEBEDOR");
    expect((await db.feePixCharge.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELED");

    const ch2 = await createPixCharge(fin.ctx, e.id, "COB");
    const id2 = (await db.feePixCharge.findUniqueOrThrow({ where: { txid: ch2.txid } })).id;
    fake.pay(ch2.txid);
    await expect(cancelPixCharge(fin.ctx, id2)).rejects.toThrow(/já foi pago/);
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("PAID");

    const e3 = await createEntry(fin.ctx, entry(client.id, { amount: "10,00" }));
    const ch3 = await createPixCharge(fin.ctx, e3.id, "COB");
    fake.pay(ch3.txid);
    const id3 = (await db.feePixCharge.findUniqueOrThrow({ where: { txid: ch3.txid } })).id;
    expect(await checkPixCharge(fin.ctx, id3)).toEqual({ status: "PAID" });
    expect((await db.financeEntry.findUniqueOrThrow({ where: { id: e3.id } })).status).toBe("PAID");
  });

  it("Pix recebido para lançamento já quitado não cria segunda baixa e avisa os administradores", async () => {
    const e = await createEntry(fin.ctx, entry(client.id, { amount: "50,00" }));
    const ch = await createPixCharge(fin.ctx, e.id, "COB");
    await db.financeEntry.update({ where: { id: e.id }, data: { status: "PAID", paidAmount: "50.00" } }); // pago por fora
    const { webhookBody } = fake.pay(ch.txid);
    await handleItauPixWebhook(A.org.id, token, webhookBody);
    expect(await db.financePayment.count({ where: { entryId: e.id } })).toBe(0);
    expect(await db.notification.count({ where: { organizationId: A.org.id, link: `/financeiro/lancamentos/${e.id}` } })).toBeGreaterThan(0);
  });

  it("atalho Cobrar no Pix (lista e processo): só a receber em aberto com cliente; avisa Pix já aberto; some para quem não lança", async () => {
    const ok = await createEntry(fin.ctx, entry(client.id));
    const withPix = await createEntry(fin.ctx, entry(client.id));
    await createPixCharge(fin.ctx, withPix.id, "COB");
    const noClient = await createEntry(fin.ctx, entry("", { counterparty: "Avulso" }));
    const payable = await createEntry(fin.ctx, entry(client.id, { kind: "PAYABLE", type: "EXPENSE" }));
    const rows = await db.financeEntry.findMany({ where: { id: { in: [ok.id, withPix.id, noClient.id, payable.id] } }, select: { id: true, kind: true, status: true, clientId: true } });
    const info = await pixQuickChargeInfo(fin.ctx, rows);
    expect(info[ok.id]).toEqual({ can: true, openPix: false });
    expect(info[withPix.id]).toEqual({ can: true, openPix: true });
    expect(info[noClient.id]).toBeUndefined();
    expect(info[payable.id]).toBeUndefined();
    expect(await pixQuickChargeInfo(lawyer.ctx, rows)).toEqual({});
  });

  it("outro escritório não vê nem usa as cobranças; desligado ignora avisos", async () => {
    const B = await makeOrgWithOwner("pixi-b");
    const any = await db.feePixCharge.findFirstOrThrow({ where: { organizationId: A.org.id } });
    await expect(cancelPixCharge(B.ctx, any.id)).rejects.toThrow(/não encontrada/);
    expect(await listPixCharges(B.ctx, any.entryId)).toEqual([]);
    await setItauPixEnabled(fin.ctx, false);
    expect(await handleItauPixWebhook(A.org.id, token, { pix: [] })).toMatchObject({ status: "ignored_disabled" });
  });
});
