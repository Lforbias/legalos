import { createHash, randomUUID } from "node:crypto";
import type { ItauStatementConfig } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { fromCents } from "@/lib/finance/money";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import * as itau from "@/lib/pix/itau";
import { certKey } from "@/lib/security/pfx";
import { decryptSecret, encryptSecret } from "@/lib/security/totp";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { __itauCaForTests } from "./fee-pix-itau.service";

/**
 * Extrato da conta corrente Itaú pela API (account-statement v1), como na collection Postman do escritório.
 * Só LÊ o extrato: as linhas entram na conciliação bancária como pendentes e nenhuma baixa é feita sem uma pessoa
 * confirmar. Credenciais próprias do extrato (outro client_id), cifradas no cofre; certificado próprio ou o do Pix.
 * Sem duplicar: cada lançamento do Itaú vira uma impressão digital única por conta (índice único já existente).
 */
const vaultKey = () => {
  const k = certKey();
  if (!k) throw new ConflictError("A chave do cofre (CERT_ENCRYPTION_KEY) não está configurada no servidor.");
  return k;
};
const seal = (s: string) => encryptSecret(s, vaultKey());
const open = (s: string) => decryptSecret(s, vaultKey());

const MAX_DAYS = 31;
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
const MAX_LINES = 5000;
const AUTO_EVERY_MS = 6 * 3600_000;
const AUTO_DAYS_BACK = 3;
const MAX_PEM = 20 * 1024;

function assertReconciliationEnabled() {
  if (!reconciliationEnabled()) throw new ConflictError("A conciliação bancária está desativada neste servidor (LEGALOS_FIN_CONCILIACAO).");
}

function httpsUrlOrNull(v: string | undefined, field: string): string | null {
  const t = v?.trim();
  if (!t) return null;
  let u: URL;
  try { u = new URL(t); } catch { throw new ValidationError("Endereço inválido.", { [field]: ["Endereço inválido."] }); }
  if (u.protocol !== "https:") throw new ValidationError("O endereço precisa começar com https://", { [field]: ["Use https://"] });
  return u.toString().replace(/\/+$/, "");
}

async function clientCfg(row: ItauStatementConfig): Promise<itau.ItauPixConfig> {
  let certPem = row.certEnc ? open(row.certEnc) : null;
  let keyPem = row.keyEnc ? open(row.keyEnc) : null;
  if (row.usePixCert) {
    const pix = await db.feeItauPixConfig.findUnique({ where: { organizationId: row.organizationId }, select: { certEnc: true, keyEnc: true } });
    if (!pix?.certEnc || !pix.keyEnc) throw new ConflictError("O certificado do Pix Itaú não está cadastrado. Envie um certificado para o extrato.");
    certPem = open(pix.certEnc);
    keyPem = open(pix.keyEnc);
  }
  const ca = __itauCaForTests();
  return {
    clientId: open(row.clientIdEnc),
    clientSecret: open(row.clientSecretEnc),
    certPem,
    keyPem,
    tokenUrl: row.tokenUrl ?? itau.ITAU_URLS.prod.token,
    apiUrl: row.apiUrl ?? itau.ITAU_STATEMENT_URL,
    ...(ca ? { ca } : {}),
  };
}

const accountKey = (row: ItauStatementConfig) => `${row.agency}${row.account}`;

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof itau.ItauPixError) throw new ConflictError(e.message);
    throw e;
  }
}

// ---------------- configuração ----------------
export async function getItauStatementStatus(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const [row, pix] = await Promise.all([
    db.itauStatementConfig.findUnique({ where: { organizationId: ctx.organizationId } }),
    db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId }, select: { certEnc: true, certSubject: true } }),
  ]);
  let clientIdHint: string | null = null;
  if (row) { try { const id = open(row.clientIdEnc); clientIdHint = id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : "…"; } catch { clientIdHint = null; } }
  return {
    configured: !!row,
    clientIdHint,
    agency: row?.agency ?? "",
    account: row?.account ?? "",
    financeAccountId: row?.financeAccountId ?? null,
    hasCert: !!row?.certEnc,
    certSubject: row?.certSubject ?? null,
    certNotAfter: row?.certNotAfter ?? null,
    usePixCert: row?.usePixCert ?? false,
    pixCertAvailable: !!pix?.certEnc,
    pixCertSubject: pix?.certSubject ?? null,
    tokenUrl: row?.tokenUrl ?? null,
    apiUrl: row?.apiUrl ?? null,
    autoImport: row?.autoImport ?? false,
    lastImportAt: row?.lastImportAt ?? null,
    lastError: row?.lastError ?? null,
    defaults: { token: itau.ITAU_URLS.prod.token, api: itau.ITAU_STATEMENT_URL },
  };
}

export type ItauStatementConfigInput = {
  clientId?: string; clientSecret?: string; certPem?: string; keyPem?: string; usePixCert: boolean;
  agency: string; account: string; financeAccountId: string; tokenUrl?: string; apiUrl?: string; autoImport: boolean;
};

export async function saveItauStatementConfig(ctx: TenantContext, input: ItauStatementConfigInput) {
  assertCan(ctx, "finance:manage");
  vaultKey();
  const agency = input.agency.replace(/\D/g, "");
  const account = input.account.replace(/\D/g, "");
  if (agency.length !== 4) throw new ValidationError("A agência tem 4 dígitos.", { agency: ["4 dígitos."] });
  if (account.length < 2 || account.length > 8) throw new ValidationError("Informe a conta com o dígito (até 8 números).", { account: ["Conta com dígito."] });
  const fa = await db.financeAccount.findFirst({ where: { id: input.financeAccountId, organizationId: ctx.organizationId, deletedAt: null, active: true }, select: { id: true } });
  if (!fa) throw new ValidationError("Escolha a conta do sistema que recebe as linhas do extrato.", { financeAccountId: ["Conta inválida."] });
  const clientId = input.clientId?.trim();
  const clientSecret = input.clientSecret?.trim();
  if (clientId && (clientId.length < 8 || clientId.length > 200 || /\s/.test(clientId))) throw new ValidationError("O client_id parece inválido.", { clientId: ["client_id inválido."] });
  if (clientSecret && (clientSecret.length < 8 || clientSecret.length > 500 || /\s/.test(clientSecret))) throw new ValidationError("O client_secret parece inválido.", { clientSecret: ["client_secret inválido."] });
  const certPem = input.certPem?.trim() || undefined;
  const keyPem = input.keyPem?.trim() || undefined;
  if (!!certPem !== !!keyPem) throw new ValidationError("Envie o certificado (.crt) e a chave (.key) juntos.");
  if ((certPem?.length ?? 0) > MAX_PEM || (keyPem?.length ?? 0) > MAX_PEM) throw new ValidationError("Arquivo de certificado grande demais.");
  let certInfo: itau.CertInfo | null = null;
  if (certPem && keyPem) {
    try { certInfo = itau.inspectCertPair(certPem, keyPem); } catch (e) { throw new ValidationError(e instanceof Error ? e.message : "Certificado inválido.", { cert: ["Certificado inválido."] }); }
  }
  const existing = await db.itauStatementConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!existing && (!clientId || !clientSecret)) throw new ValidationError("Informe o client_id e o client_secret do extrato.", { clientId: ["Obrigatório."], clientSecret: ["Obrigatório."] });
  const usePixCert = input.usePixCert && !certPem;
  if (usePixCert) {
    const pix = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId }, select: { certEnc: true } });
    if (!pix?.certEnc) throw new ValidationError("O Pix Itaú não tem certificado cadastrado. Envie o certificado do extrato.", { cert: ["Envie o certificado."] });
  } else if (!certPem && !existing?.certEnc) {
    throw new ValidationError("O Itaú exige o certificado (.crt) e a chave (.key). Envie os arquivos ou use o certificado do Pix Itaú.", { cert: ["Envie o certificado."] });
  }
  const data = {
    agency, account: account.padStart(8, "0"), financeAccountId: fa.id, usePixCert, autoImport: input.autoImport,
    tokenUrl: httpsUrlOrNull(input.tokenUrl, "tokenUrl"), apiUrl: httpsUrlOrNull(input.apiUrl, "apiUrl"), updatedById: ctx.userId,
    ...(clientId ? { clientIdEnc: seal(clientId) } : {}),
    ...(clientSecret ? { clientSecretEnc: seal(clientSecret) } : {}),
    ...(certPem && keyPem && certInfo ? { certEnc: seal(certPem), keyEnc: seal(keyPem), certSubject: certInfo.subject, certNotAfter: certInfo.notAfter } : {}),
  };
  if (existing) await db.itauStatementConfig.update({ where: { organizationId: ctx.organizationId }, data });
  else await db.itauStatementConfig.create({ data: { ...data, organizationId: ctx.organizationId, clientIdEnc: seal(clientId!), clientSecretEnc: seal(clientSecret!) } });
  await audit({ action: "finance.itau_statement_config", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { clientIdChanged: !!clientId, secretChanged: !!clientSecret, certChanged: !!certPem, usePixCert, autoImport: input.autoImport }, meta: ctx.meta });
}

/** Testa token + leitura do extrato de hoje (uma página pequena). Não grava linhas. */
export async function testItauStatement(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const row = await db.itauStatementConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) throw new ConflictError("Cadastre as credenciais do extrato antes de testar.");
  const cfg = await clientCfg(row);
  const today = todayYmd(ctx.timezone);
  await call(() => itau.getToken(cfg, { fresh: true }));
  const json = await call(() => itau.fetchStatementPage(cfg, { accountKey: accountKey(row), start: today, end: today, page: 0, pageSize: 50 }).catch((e) => {
    if (e instanceof itau.ItauPixError && (e.status === 400 || e.status === 422)) return itau.fetchStatementPage(cfg, { accountKey: accountKey(row), start: today, end: today, page: 1, pageSize: 50 });
    throw e;
  }));
  const page = itau.readStatementPage(json);
  await db.itauStatementConfig.update({ where: { organizationId: ctx.organizationId }, data: { lastError: null } });
  return { ok: true as const, todayLines: page.items.length, unread: page.total - page.items.length - page.skipped };
}

// ---------------- importação ----------------
type FetchResult = { items: itau.StatementItem[]; rows: number; skipped: number; fieldsSeen: string[] };

async function fetchAll(cfg: itau.ItauPixConfig, key: string, start: string, end: string): Promise<FetchResult> {
  const out: FetchResult = { items: [], rows: 0, skipped: 0, fieldsSeen: [] };
  let page = 0;
  let first: unknown;
  try {
    first = await itau.fetchStatementPage(cfg, { accountKey: key, start, end, page, pageSize: PAGE_SIZE });
  } catch (e) {
    // a API pode contar páginas a partir de 1
    if (!(e instanceof itau.ItauPixError && (e.status === 400 || e.status === 422))) throw e;
    page = 1;
    first = await itau.fetchStatementPage(cfg, { accountKey: key, start, end, page, pageSize: PAGE_SIZE });
  }
  const startPage = page;
  let json = first;
  let previousSig = "";
  for (let n = 0; n < MAX_PAGES; n++) {
    const p = itau.readStatementPage(json);
    const sig = JSON.stringify(p.items[0] ?? null, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) + p.total;
    if (n > 0 && sig === previousSig) break; // servidor ignorou a página pedida
    previousSig = sig;
    out.rows += p.total;
    out.skipped += p.skipped;
    out.items.push(...p.items);
    for (const f of p.fieldsSeen) if (!out.fieldsSeen.includes(f)) out.fieldsSeen.push(f);
    if (out.items.length > MAX_LINES) throw new ValidationError(`O período tem mais de ${MAX_LINES} lançamentos. Importe um período menor.`);
    const done = p.total === 0 || p.hasMore === false || (p.totalPages !== null && page - startPage + 1 >= p.totalPages) || (p.hasMore === null && p.totalPages === null && p.total < PAGE_SIZE);
    if (done) break;
    page++;
    json = await itau.fetchStatementPage(cfg, { accountKey: key, start, end, page, pageSize: PAGE_SIZE });
  }
  return out;
}

/** Impressão digital estável: id do Itaú quando houver; senão data+sentido+valor+descrição+ordem no dia. */
export function statementFingerprints(financeAccountId: string, items: itau.StatementItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    let base: string;
    if (it.id) base = `id:${it.id}`;
    else {
      const k = `${it.date}|${it.credit ? "C" : "D"}|${it.cents}|${it.description.toUpperCase()}`;
      const nth = (seen.get(k) ?? 0) + 1;
      seen.set(k, nth);
      base = `${k}|#${nth}`;
    }
    return createHash("sha256").update(`itau-api|${financeAccountId}|${base}`).digest("hex");
  });
}

const dmy = (ymd: string) => ymd.split("-").reverse().join("/");

async function runImport(row: ItauStatementConfig, userId: string, start: string, end: string, meta: TenantContext["meta"] | undefined) {
  const cfg = await clientCfg(row);
  let res: FetchResult;
  try {
    res = await call(() => fetchAll(cfg, accountKey(row), start, end));
  } catch (e) {
    await db.itauStatementConfig.update({ where: { id: row.id }, data: { lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500) } });
    throw e;
  }
  if (res.rows > 0 && res.items.length === 0 && res.skipped === res.rows) {
    const msg = `O Itaú devolveu ${res.rows} registro(s), mas o sistema não reconheceu data e valor. Campos recebidos: ${res.fieldsSeen.slice(0, 30).join(", ") || "nenhum"}.`;
    logger.warn("itau_statement.unrecognized", { orgId: row.organizationId, fields: res.fieldsSeen.slice(0, 50) });
    await db.itauStatementConfig.update({ where: { id: row.id }, data: { lastError: msg.slice(0, 500) } });
    throw new ConflictError(msg);
  }
  const fps = statementFingerprints(row.financeAccountId, res.items);
  const result = await db.$transaction(async (tx) => {
    if (res.items.length === 0) return { id: null as string | null, imported: 0, duplicates: 0 };
    const statement = await tx.bankStatementImport.create({
      data: { id: randomUUID(), organizationId: row.organizationId, accountId: row.financeAccountId, fileName: `Itaú (API) ${dmy(start)} a ${dmy(end)}`, importedById: userId, rowCount: 0, duplicateCount: 0, invalidCount: res.skipped },
      select: { id: true },
    });
    const created = await tx.bankStatementLine.createMany({
      data: res.items.map((it, i) => ({
        id: randomUUID(), organizationId: row.organizationId, importId: statement.id, fingerprint: fps[i]!,
        postedOn: ymdToDate(it.date), description: it.description, amount: fromCents(it.cents), direction: it.credit ? "RECEIVABLE" as const : "PAYABLE" as const,
      })),
      skipDuplicates: true,
    });
    const duplicates = res.items.length - created.count;
    if (created.count === 0) {
      await tx.bankStatementImport.delete({ where: { id: statement.id } });
      return { id: null, imported: 0, duplicates };
    }
    await tx.bankStatementImport.update({ where: { id: statement.id }, data: { rowCount: created.count, duplicateCount: duplicates } });
    await audit({ action: "finance.itau_statement_import", organizationId: row.organizationId, userId, resourceType: "bank_statement_import", resourceId: statement.id, metadata: { start, end, imported: created.count, duplicates, skipped: res.skipped }, meta }, tx);
    return { id: statement.id, imported: created.count, duplicates };
  });
  await db.itauStatementConfig.update({ where: { id: row.id }, data: { lastImportAt: new Date(), lastError: null } });
  return { ...result, skipped: res.skipped };
}

export async function importItauStatement(ctx: TenantContext, input: { start: string; end: string }) {
  assertReconciliationEnabled();
  assertCan(ctx, "finance:write");
  const row = await db.itauStatementConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) throw new NotFoundError("O extrato Itaú não está configurado (Financeiro → Cobrança).");
  const today = todayYmd(ctx.timezone);
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(input.start) || !re.test(input.end)) throw new ValidationError("Informe as datas do período.");
  if (input.start > input.end) throw new ValidationError("A data inicial é depois da final.");
  if (input.end > today) throw new ValidationError("A data final não pode ser no futuro.");
  if (addDays(input.start, MAX_DAYS - 1) < input.end) throw new ValidationError(`Importe até ${MAX_DAYS} dias por vez.`);
  return runImport(row, ctx.userId, input.start, input.end, ctx.meta);
}

/** Importação automática (rotina agendada): últimos dias, no máximo a cada 6 horas por escritório. */
export async function autoImportItauStatements(opts: { now?: Date; organizationId?: string } = {}) {
  const report = { orgs: 0, imported: 0, errors: 0 };
  if (!reconciliationEnabled()) return report;
  const now = opts.now ?? new Date();
  const rows = await db.itauStatementConfig.findMany({
    where: { autoImport: true, ...(opts.organizationId ? { organizationId: opts.organizationId } : {}), OR: [{ lastAutoAt: null }, { lastAutoAt: { lt: new Date(now.getTime() - AUTO_EVERY_MS) } }] },
    take: 50,
  });
  for (const row of rows) {
    report.orgs++;
    await db.itauStatementConfig.update({ where: { id: row.id }, data: { lastAutoAt: now } });
    if (!row.updatedById) continue;
    const today = todayYmd("America/Sao_Paulo", now);
    try {
      const r = await runImport(row, row.updatedById, addDays(today, -AUTO_DAYS_BACK), today, undefined);
      report.imported += r.imported;
    } catch (e) {
      report.errors++;
      logger.error("itau_statement.auto_failed", { orgId: row.organizationId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}
