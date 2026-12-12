import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/permissions/check";
import { __clearItauTokenCache, readStatementPage } from "@/lib/pix/itau";
import { getStatementImport } from "@/server/services/bank-reconciliation.service";
import { createAccount } from "@/server/services/finance.service";
import { saveItauPixConfig, __setItauPixCaForTests } from "@/server/services/fee-pix-itau.service";
import { autoImportItauStatements, getItauStatementStatus, importItauStatement, saveItauStatementConfig, testItauStatement } from "@/server/services/itau-statement.service";
import { addMember, makeOrgWithOwner } from "./helpers";
import { startFakeItauPix } from "./fake-itau-pix";

const TODAY = todayYmd("America/Sao_Paulo");

describe("Extrato Itaú pela API → conciliação bancária (Itaú simulado com mTLS, SÓ nos testes)", () => {
  const fake = startFakeItauPix();
  let urls: Awaited<ReturnType<typeof fake.start>>;
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let fin: Awaited<ReturnType<typeof addMember>>;
  let lawyer: Awaited<ReturnType<typeof addMember>>;
  let acc: { id: string };
  const prevFlag = process.env.LEGALOS_FIN_CONCILIACAO;
  const cfg = (o: Record<string, unknown> = {}) => ({ clientId: fake.statementCreds.clientId, clientSecret: fake.statementCreds.clientSecret, usePixCert: true, agency: "1500", account: "123456", financeAccountId: acc.id, tokenUrl: urls.tokenUrl, apiUrl: urls.statementUrl, autoImport: false, ...o });

  beforeAll(async () => {
    process.env.CERT_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
    urls = await fake.start();
    __setItauPixCaForTests(fake.ca);
    A = await makeOrgWithOwner("itst-a");
    fin = await addMember(A.org.id, "FINANCE", "itst-fin");
    lawyer = await addMember(A.org.id, "LAWYER", "itst-law");
    acc = await createAccount(fin.ctx, { name: "Itaú PJ", kind: "CHECKING", initialBalance: "", openingDate: "" });
    fake.statement.entries.push(
      { id: "T1", date: addDays(TODAY, -2), cents: 125000, credit: true, description: "PIX RECEBIDO JOSE" },
      { id: "T2", date: addDays(TODAY, -2), cents: 4590, credit: false, description: "TAR PACOTE" },
      { id: "T3", date: addDays(TODAY, -1), cents: 30000, credit: true, description: "TED RECEBIDA" },
    );
  });
  afterAll(async () => {
    __setItauPixCaForTests(undefined);
    if (prevFlag === undefined) delete process.env.LEGALOS_FIN_CONCILIACAO; else process.env.LEGALOS_FIN_CONCILIACAO = prevFlag;
    await fake.stop();
  });

  it("configuração: só quem administra o financeiro; exige certificado; segredos cifrados", async () => {
    await expect(saveItauStatementConfig(lawyer.ctx, cfg())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveItauStatementConfig(fin.ctx, cfg())).rejects.toThrow(/Pix Itaú não tem certificado/);
    await expect(saveItauStatementConfig(fin.ctx, cfg({ usePixCert: false }))).rejects.toThrow(/certificado/);
    await expect(saveItauStatementConfig(fin.ctx, cfg({ usePixCert: false, agency: "83" }))).rejects.toBeInstanceOf(ValidationError);
    // com o certificado do Pix Itaú cadastrado, o extrato pode usá-lo
    await saveItauPixConfig(fin.ctx, { clientId: fake.creds.clientId, clientSecret: fake.creds.clientSecret, pixKey: "12345678000199", sandbox: false, accountId: acc.id, tokenUrl: urls.tokenUrl, apiUrl: urls.apiUrl, certPem: fake.client.cert, keyPem: fake.client.key });
    await saveItauStatementConfig(fin.ctx, cfg());
    const row = await db.itauStatementConfig.findUniqueOrThrow({ where: { organizationId: A.org.id } });
    expect(JSON.stringify(row)).not.toContain(fake.statementCreds.clientSecret);
    expect(row.account).toBe("00123456");
    const st = await getItauStatementStatus(fin.ctx);
    expect(st).toMatchObject({ configured: true, clientIdHint: "extr…0002", usePixCert: true, agency: "1500" });
  });

  it("testa a conexão com o mesmo formato da collection (apikey do extrato, gzip, mTLS)", async () => {
    __clearItauTokenCache();
    expect(await testItauStatement(fin.ctx)).toMatchObject({ ok: true });
    const req = fake.requests.findLast((r) => r.path.startsWith("/statement/v1/statements/"))!;
    expect(req.path).toBe("/statement/v1/statements/150000123456");
    expect(req.apikey).toBe(fake.statementCreds.clientId);
    expect(req.clientCn).toContain("ESCRITORIO TESTE");
  });

  it("importa o período como linhas pendentes da conciliação, sem saldo e sem baixar nada", async () => {
    await expect(importItauStatement(lawyer.ctx, { start: addDays(TODAY, -7), end: TODAY })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(importItauStatement(fin.ctx, { start: addDays(TODAY, -40), end: TODAY })).rejects.toThrow(/31 dias/);
    await expect(importItauStatement(fin.ctx, { start: TODAY, end: addDays(TODAY, 1) })).rejects.toThrow(/futuro/);
    const r = await importItauStatement(fin.ctx, { start: addDays(TODAY, -7), end: TODAY });
    expect(r).toMatchObject({ imported: 3, duplicates: 0 });
    const imp = await getStatementImport(fin.ctx, r.id!);
    const lines = imp.lines.map((l) => ({ d: l.description, a: String(l.amount), dir: l.direction, s: l.status })).sort((x, y) => x.d.localeCompare(y.d));
    expect(lines).toEqual([
      { d: "PIX RECEBIDO JOSE", a: "1250", dir: "RECEIVABLE", s: "PENDING" },
      { d: "TAR PACOTE", a: "45.9", dir: "PAYABLE", s: "PENDING" },
      { d: "TED RECEBIDA", a: "300", dir: "RECEIVABLE", s: "PENDING" },
    ]);
    expect(await db.financePayment.count({ where: { organizationId: A.org.id } })).toBe(0);
  });

  it("importar de novo não duplica; só entram os lançamentos novos", async () => {
    const again = await importItauStatement(fin.ctx, { start: addDays(TODAY, -7), end: TODAY });
    expect(again).toMatchObject({ id: null, imported: 0, duplicates: 3 });
    fake.statement.entries.push({ id: "T4", date: TODAY, cents: 10000, credit: true, description: "PIX RECEBIDO MARIA" });
    const more = await importItauStatement(fin.ctx, { start: addDays(TODAY, -7), end: TODAY });
    expect(more).toMatchObject({ imported: 1, duplicates: 3 });
  });

  it("percorre várias páginas (e aceita API que conta páginas a partir de 1)", async () => {
    const many = Array.from({ length: 2300 }, (_, i) => ({ id: `M${i}`, date: addDays(TODAY, -10), cents: 100 + i, credit: i % 2 === 0, description: `LANCAMENTO ${i}` }));
    fake.statement.entries.push(...many);
    fake.statement.pageBase = 1;
    const r = await importItauStatement(fin.ctx, { start: addDays(TODAY, -10), end: addDays(TODAY, -10) });
    expect(r.imported).toBe(2300);
    fake.statement.pageBase = 0;
  });

  it("outro formato (campos em português, sem id, valor negativo): lê e não duplica ao repetir", async () => {
    fake.statement.format = "pt";
    const start = addDays(TODAY, -2);
    const r1 = await importItauStatement(fin.ctx, { start, end: start });
    // sem id do Itaú a impressão digital é outra: as 2 linhas desse dia entram como importação nova, uma vez só
    expect(r1.imported).toBe(2);
    const imp = await getStatementImport(fin.ctx, r1.id!);
    expect(imp.lines.find((l) => l.description === "TAR PACOTE")!.direction).toBe("PAYABLE");
    expect((await importItauStatement(fin.ctx, { start, end: start })).imported).toBe(0);
    fake.statement.format = "en";
  });

  it("formato desconhecido: não importa nada e diz quais campos vieram", async () => {
    fake.statement.format = "weird";
    await expect(importItauStatement(fin.ctx, { start: addDays(TODAY, -1), end: TODAY })).rejects.toThrow(/how_much, when/);
    expect((await getItauStatementStatus(fin.ctx)).lastError).toMatch(/não reconheceu/);
    fake.statement.format = "en";
  });

  it("importação automática respeita o intervalo de 6 horas e o liga/desliga", async () => {
    expect((await autoImportItauStatements({ organizationId: A.org.id })).orgs).toBe(0);
    await saveItauStatementConfig(fin.ctx, cfg({ clientId: undefined, clientSecret: undefined, autoImport: true }));
    fake.statement.entries.push({ id: "T5", date: TODAY, cents: 7700, credit: true, description: "PIX RECEBIDO AUTO" });
    const r = await autoImportItauStatements({ organizationId: A.org.id });
    expect(r).toMatchObject({ orgs: 1, imported: 1, errors: 0 });
    expect((await autoImportItauStatements({ organizationId: A.org.id })).orgs).toBe(0);
  });

  it("leitura tolerante: saldo é ignorado, D/C e sinal decidem o sentido", () => {
    const p = readStatementPage({ items: [
      { data: "2026-12-01", valor: "1.234,56", tipo: "C", historico: "DEPOSITO" },
      { data: "2026-12-01", valor: "-10,00", historico: "TARIFA" },
      { data: "2026-12-01", valor: "500,00", historico: "SALDO DO DIA" },
    ] });
    expect(p.items.map((i) => [i.cents, i.credit])).toEqual([[123456n, true], [1000n, false]]);
    expect(p.skipped).toBe(1);
  });

  it("conciliação desligada no servidor: não importa", async () => {
    process.env.LEGALOS_FIN_CONCILIACAO = "0";
    await expect(importItauStatement(fin.ctx, { start: TODAY, end: TODAY })).rejects.toBeInstanceOf(ConflictError);
    process.env.LEGALOS_FIN_CONCILIACAO = "1";
  });
});
