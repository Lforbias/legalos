import { randomBytes, timingSafeEqual } from "node:crypto";
import { syncCommissions } from "./commission.service";
import { Prisma, type FeeItauPixConfig, type FeePixCharge } from "@prisma/client";
import QRCode from "qrcode";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { fromCents, toCents } from "@/lib/finance/money";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import * as itau from "@/lib/pix/itau";
import { certKey } from "@/lib/security/pfx";
import { decryptSecret, encryptSecret } from "@/lib/security/totp";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { cancelBolecode, checkBolecode, settleCreatingBolecode } from "./fee-bolecode-itau.service";
import { appUrl } from "./auth.service";
import { notify } from "./notification.service";
import { moneyAlertRecipients, warnOpenCharges } from "./open-charges.service";

/**
 * Cobrança Pix de honorários pela API Pix do Itaú (conta DO ESCRITÓRIO). Nasce desligada.
 * - Gera cob (imediata) ou cobv (com vencimento) a partir de um lançamento a receber, só quando uma pessoa clica.
 * - Baixa automática: o webhook do Itaú só AVISA; antes de baixar, o sistema confirma o Pix na própria API do Itaú
 *   (GET /pix/{e2eid}, com mTLS) e usa os dados de lá — um aviso forjado não dá baixa.
 * - Idempotente: cada endToEndId dá uma baixa só (índice único em fee_pix_receipts).
 * - Conferência periódica (/api/cron/pix-itau) pega o que o webhook perder.
 * Credenciais e certificado ficam cifrados com a chave do cofre (CERT_ENCRYPTION_KEY).
 */
const vaultKey = () => {
  const k = certKey();
  if (!k) throw new ConflictError("A chave do cofre (CERT_ENCRYPTION_KEY) não está configurada no servidor.");
  return k;
};
const seal = (s: string) => encryptSecret(s, vaultKey());
const open = (s: string) => decryptSecret(s, vaultKey());

const COB_EXPIRATION_S = 7 * 24 * 3600; // padrão: cob imediata vale 7 dias
/** Limites do prazo do Pix imediato que o escritório pode escolher: de 10 minutos a 30 dias. */
export const COB_EXPIRATION_MIN_S = 10 * 60;
export const COB_EXPIRATION_MAX_S = 30 * 24 * 3600;
const COBV_DAYS_AFTER_DUE = 30; // cobv aceita pagamento até 30 dias depois do vencimento
export const MAX_PEM_BYTES = 20 * 1024;

let caOverride: string | undefined;
/** Só para testes: confiar no certificado do servidor simulado. */
export function __setItauPixCaForTests(ca: string | undefined) { caOverride = ca; }
export const __itauCaForTests = () => caOverride;

type Loaded = { row: FeeItauPixConfig; cfg: itau.ItauPixConfig };

export function toClientCfg(row: FeeItauPixConfig): itau.ItauPixConfig {
  const urls = row.sandbox ? itau.ITAU_URLS.sandbox : itau.ITAU_URLS.prod;
  return {
    clientId: open(row.clientIdEnc),
    clientSecret: open(row.clientSecretEnc),
    certPem: row.certEnc ? open(row.certEnc) : null,
    keyPem: row.keyEnc ? open(row.keyEnc) : null,
    tokenUrl: row.tokenUrl ?? urls.token,
    apiUrl: row.apiUrl ?? urls.api,
    ...(caOverride ? { ca: caOverride } : {}),
  };
}

export async function loadConfig(orgId: string, opts: { requireEnabled: boolean }): Promise<Loaded> {
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: orgId } });
  if (!row) throw new ConflictError("Pix Itaú não configurado. Cadastre as credenciais em Financeiro → Cobrança.");
  if (opts.requireEnabled && !row.enabled) throw new ConflictError("A cobrança por Pix Itaú está desligada. Ligue em Financeiro → Cobrança.");
  return { row, cfg: toClientCfg(row) };
}

/** Converte erro do Itaú em erro de negócio (mensagem já em português). */
export async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof itau.ItauPixError) throw new ConflictError(e.message);
    throw e;
  }
}

export function pixWebhookUrl(orgId: string, token: string): string {
  const base = (process.env.PIX_WEBHOOK_BASE_URL?.trim() || appUrl("")).replace(/\/+$/, "");
  return `${base}/api/webhooks/pix-itau/${orgId}/${token}`;
}

// ---------------- configuração ----------------
export async function getItauPixStatus(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) return { configured: false as const, enabled: false, sandbox: true, accountId: null, pixKey: "", hasCert: false, certSubject: null, certNotAfter: null, clientIdHint: null, tokenUrl: null, apiUrl: null, cobExpirationS: COB_EXPIRATION_S, webhookUrl: null, webhookRegisteredAt: null, webhookLastAt: null, defaults: itau.ITAU_URLS };
  let clientIdHint: string | null = null;
  try { const id = open(row.clientIdEnc); clientIdHint = id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : "…"; } catch { clientIdHint = null; }
  return {
    configured: true as const,
    enabled: row.enabled,
    sandbox: row.sandbox,
    accountId: row.accountId,
    pixKey: row.pixKey,
    hasCert: !!row.certEnc,
    certSubject: row.certSubject,
    certNotAfter: row.certNotAfter,
    clientIdHint,
    tokenUrl: row.tokenUrl,
    apiUrl: row.apiUrl,
    cobExpirationS: row.cobExpirationS,
    webhookUrl: pixWebhookUrl(ctx.organizationId, row.webhookToken),
    webhookRegisteredAt: row.webhookRegisteredAt,
    webhookLastAt: row.webhookLastAt,
    defaults: itau.ITAU_URLS,
  };
}

export type ItauPixConfigInput = { clientId?: string; clientSecret?: string; certPem?: string; keyPem?: string; pixKey: string; sandbox: boolean; accountId: string; tokenUrl?: string; apiUrl?: string };

const PIX_KEY_RE = /^(\d{11}|\d{14}|\+55\d{10,11}|[^\s@]+@[^\s@]+\.[^\s@]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function httpsUrlOrNull(v: string | undefined, field: string): string | null {
  const t = v?.trim();
  if (!t) return null;
  let u: URL;
  try { u = new URL(t); } catch { throw new ValidationError("Endereço inválido.", { [field]: ["Endereço inválido."] }); }
  if (u.protocol !== "https:") throw new ValidationError("O endereço precisa começar com https://", { [field]: ["Use https://"] });
  return u.toString().replace(/\/+$/, "");
}

export async function saveItauPixConfig(ctx: TenantContext, input: ItauPixConfigInput) {
  assertCan(ctx, "finance:manage");
  vaultKey();
  const account = await db.financeAccount.findFirst({ where: { id: input.accountId, organizationId: ctx.organizationId, deletedAt: null, active: true }, select: { id: true } });
  if (!account) throw new ValidationError("Escolha a conta onde os recebimentos serão baixados.", { accountId: ["Conta inválida."] });
  const pixKey = input.pixKey.trim();
  if (!PIX_KEY_RE.test(pixKey)) throw new ValidationError("Chave Pix inválida: use CNPJ/CPF só com números, e-mail, celular (+55…) ou chave aleatória.", { pixKey: ["Chave Pix inválida."] });
  const clientId = input.clientId?.trim();
  const clientSecret = input.clientSecret?.trim();
  if (clientId && (clientId.length < 8 || clientId.length > 200 || /\s/.test(clientId))) throw new ValidationError("O client_id parece inválido.", { clientId: ["client_id inválido."] });
  if (clientSecret && (clientSecret.length < 8 || clientSecret.length > 500 || /\s/.test(clientSecret))) throw new ValidationError("O client_secret parece inválido.", { clientSecret: ["client_secret inválido."] });
  const certPem = input.certPem?.trim() || undefined;
  const keyPem = input.keyPem?.trim() || undefined;
  if (!!certPem !== !!keyPem) throw new ValidationError("Envie o certificado (.crt) e a chave (.key) juntos.");
  if ((certPem?.length ?? 0) > MAX_PEM_BYTES || (keyPem?.length ?? 0) > MAX_PEM_BYTES) throw new ValidationError("Arquivo de certificado grande demais.");
  let certInfo: itau.CertInfo | null = null;
  if (certPem && keyPem) {
    try { certInfo = itau.inspectCertPair(certPem, keyPem); } catch (e) { throw new ValidationError(e instanceof Error ? e.message : "Certificado inválido.", { cert: ["Certificado inválido."] }); }
  }
  const tokenUrl = httpsUrlOrNull(input.tokenUrl, "tokenUrl");
  const apiUrl = httpsUrlOrNull(input.apiUrl, "apiUrl");

  const existing = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!existing && (!clientId || !clientSecret)) throw new ValidationError("Informe o client_id e o client_secret do Itaú.", { clientId: ["Obrigatório."], clientSecret: ["Obrigatório."] });
  const hasCert = !!certPem || !!existing?.certEnc;
  if (!input.sandbox && !hasCert) throw new ValidationError("Em produção o Itaú exige o certificado (.crt) e a chave (.key) emitidos para o escritório.", { cert: ["Envie o certificado."] });
  const credsChanged = !!clientId || !!clientSecret || !!certPem || !existing || existing.sandbox !== input.sandbox || existing.pixKey !== pixKey || (existing.tokenUrl ?? null) !== tokenUrl || (existing.apiUrl ?? null) !== apiUrl;

  const data = {
    pixKey,
    sandbox: input.sandbox,
    accountId: account.id,
    tokenUrl,
    apiUrl,
    updatedById: ctx.userId,
    ...(clientId ? { clientIdEnc: seal(clientId) } : {}),
    ...(clientSecret ? { clientSecretEnc: seal(clientSecret) } : {}),
    ...(certPem && keyPem && certInfo ? { certEnc: seal(certPem), keyEnc: seal(keyPem), certSubject: certInfo.subject, certNotAfter: certInfo.notAfter } : {}),
    // credenciais/endereços/chave mudaram: desliga e pede para testar e registrar o webhook de novo
    ...(credsChanged ? { enabled: false, webhookRegisteredAt: null } : {}),
  };
  if (existing) await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data });
  else await db.feeItauPixConfig.create({ data: { ...data, organizationId: ctx.organizationId, clientIdEnc: seal(clientId!), clientSecretEnc: seal(clientSecret!), webhookToken: randomBytes(24).toString("hex") } });
  await audit({ action: "finance.pix_itau_config", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { sandbox: input.sandbox, clientIdChanged: !!clientId, secretChanged: !!clientSecret, certChanged: !!certPem, customUrls: !!(tokenUrl || apiUrl) }, meta: ctx.meta });
}

/** Testa token + uma consulta autenticada (webhook da chave). Não cria nada no Itaú. */
const sameUrl = (a: string | undefined, b: string) => !!a && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

export async function testItauPix(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  await call(() => itau.getToken(cfg, { fresh: true }));
  const hook = await call(() => itau.getWebhook(cfg, row.pixKey));
  const registered = sameUrl(hook?.webhookUrl, pixWebhookUrl(ctx.organizationId, row.webhookToken));
  // mantém a tela em dia com o que o Itaú diz (ex.: registro que terminou depois de um timeout)
  if (registered !== !!row.webhookRegisteredAt) await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { webhookRegisteredAt: registered ? (row.webhookRegisteredAt ?? new Date()) : null } });
  return { ok: true as const, webhookRegistered: registered };
}

/** O Itaú responde 504 ("Endpoint request timed out") quando não consegue validar o endereço a tempo — em geral porque testa o webhook com mTLS. */
const WEBHOOK_TIMEOUT_MSG = "O Itaú não conseguiu validar o endereço do webhook a tempo. Ao registrar, o Itaú chama o endereço usando mTLS (certificado de cliente) e o servidor precisa pedir esse certificado. Configure o subdomínio do webhook com mTLS (docs/pix-itau.md) e registre de novo. Enquanto isso, a conferência a cada 15 minutos continua dando a baixa dos Pix pagos.";

export async function registerItauPixWebhook(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  const url = pixWebhookUrl(ctx.organizationId, row.webhookToken);
  if (!url.startsWith("https://")) throw new ConflictError("O webhook precisa de um endereço público em https (APP_URL ou PIX_WEBHOOK_BASE_URL).");
  try {
    await itau.putWebhook(cfg, row.pixKey, url);
  } catch (e) {
    if (!(e instanceof itau.ItauPixError)) throw e;
    // 503 rápido (sem o Itaú chamar o servidor) não é timeout de validação: mostra o que o Itaú disse
    const slow = e.status === 0 || e.status === 408 || e.status === 504 || /timed out|timeout|demorou/i.test(e.message);
    logger.warn("pix_itau.webhook_register_failed", { orgId: ctx.organizationId, status: e.status, itau: e.message.slice(0, 300) });
    if (!slow) throw new ConflictError(`${e.message} (código ${e.status} do Itaú)`);
    // o registro pode ter terminado do lado do Itaú depois do timeout: confere antes de dar erro
    const hook = await itau.getWebhook(cfg, row.pixKey).catch(() => null);
    if (!sameUrl(hook?.webhookUrl, url)) {
      throw new ConflictError(WEBHOOK_TIMEOUT_MSG);
    }
  }
  await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { webhookRegisteredAt: new Date(), updatedById: ctx.userId } });
  await audit({ action: "finance.pix_itau_webhook_register", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { pixKey: row.pixKey, url }, meta: ctx.meta });
}

export async function setItauPixEnabled(ctx: TenantContext, on: boolean) {
  assertCan(ctx, "finance:manage");
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) throw new ConflictError("Cadastre as credenciais do Itaú antes de ligar.");
  if (on && !row.accountId) throw new ConflictError("Escolha a conta de baixa antes de ligar.");
  if (on && !row.sandbox && !row.certEnc) throw new ConflictError("Em produção o certificado do Itaú é obrigatório.");
  await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { enabled: on, updatedById: ctx.userId } });
  await audit({ action: on ? "finance.pix_itau_on" : "finance.pix_itau_off", organizationId: ctx.organizationId, userId: ctx.userId, meta: ctx.meta });
}

/** Prazo para pagar o Pix imediato, escolhido pelo escritório (vale para os Pix gerados daqui em diante). */
export async function setItauPixExpiration(ctx: TenantContext, seconds: number) {
  assertCan(ctx, "finance:manage");
  if (!Number.isInteger(seconds) || seconds < COB_EXPIRATION_MIN_S || seconds > COB_EXPIRATION_MAX_S) {
    throw new ValidationError("O prazo do Pix vai de 10 minutos a 30 dias.", { cobExpiration: ["Entre 10 minutos e 30 dias."] });
  }
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId }, select: { id: true } });
  if (!row) throw new ConflictError("Cadastre as credenciais do Itaú antes.");
  await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { cobExpirationS: seconds, updatedById: ctx.userId } });
  await audit({ action: "finance.pix_itau_expiration", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { seconds }, meta: ctx.meta });
}

export async function isItauPixEnabled(orgId: string): Promise<boolean> {
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: orgId }, select: { enabled: true } });
  return !!row?.enabled;
}

// ---------------- cobrança ----------------
const cents = (d: { toString(): string } | null | undefined) => (d == null ? 0n : (toCents(d.toString()) ?? 0n));
const m2 = (d: { toString(): string }) => fromCents(cents(d));
const OPEN_STATUSES = ["CREATING", "PENDING"];

export async function createPixCharge(ctx: TenantContext, entryId: string, kind: "COB" | "COBV") {
  assertCan(ctx, "finance:write");
  if (kind !== "COB" && kind !== "COBV") throw new ValidationError("Escolha Pix imediato ou Pix com vencimento.");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: true });
  const entry = await db.financeEntry.findFirst({ where: { id: entryId, organizationId: ctx.organizationId, kind: "RECEIVABLE" } });
  if (!entry) throw new NotFoundError("Lançamento a receber não encontrado.");
  if (entry.status !== "OPEN" && entry.status !== "PARTIAL") throw new ConflictError("Só dá para cobrar lançamento em aberto.");
  if (!entry.clientId) throw new ValidationError("O lançamento precisa ter um cliente para gerar o Pix.");
  const client = await db.client.findFirst({ where: { id: entry.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, document: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const doc = (client.document ?? "").replace(/\D/g, "");
  const devedor: itau.Devedor | undefined = doc.length === 11 ? { cpf: doc, nome: client.name.slice(0, 200) } : doc.length === 14 ? { cnpj: doc, nome: client.name.slice(0, 200) } : undefined;
  if (kind === "COBV" && !devedor) throw new ValidationError("Pix com vencimento exige CPF ou CNPJ do cliente no cadastro.");
  const remaining = cents(entry.amount) - cents(entry.paidAmount);
  if (remaining <= 0n) throw new ConflictError("Não há saldo a cobrar.");
  const valor = fromCents(remaining);
  const today = todayYmd(ctx.timezone);
  const due = dateToYmd(entry.dueDate);
  const vencimento = due < today ? today : due;
  const txid = itau.newTxid();

  // Reserva antes de chamar o Itaú: impede duas cobranças abertas ao mesmo tempo para o mesmo lançamento.
  const reserved = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM finance_entries WHERE id = ${entryId}::uuid FOR UPDATE`;
    const open = await tx.feePixCharge.findFirst({ where: { organizationId: ctx.organizationId, entryId, status: { in: OPEN_STATUSES } }, select: { id: true } });
    if (open) return null;
    const other = await tx.feeCharge.findFirst({ where: { organizationId: ctx.organizationId, entryId, status: { in: ["CREATING", "PENDING", "OVERDUE"] } }, select: { id: true } });
    if (other) throw new ConflictError("Já existe um boleto ou Pix do Asaas em aberto (ou vencido) para este lançamento. Cancele-o antes de gerar o Pix.");
    return tx.feePixCharge.create({ data: { organizationId: ctx.organizationId, entryId, clientId: client.id, txid, kind, value: valor, dueDate: kind === "COBV" ? ymdToDate(vencimento) : null, status: "CREATING", pixCopiaECola: "", createdById: ctx.userId }, select: { id: true } });
  });
  if (!reserved) throw new ConflictError("Já existe um Pix em aberto para este lançamento. Cancele-o antes de gerar outro.");

  const solicitacao = `Honorários — ${entry.description}`.slice(0, 140);
  let cob: itau.CobResponse;
  try {
    cob = kind === "COB"
      ? await itau.createCob(cfg, txid, { chave: row.pixKey, valor, expiracao: row.cobExpirationS || COB_EXPIRATION_S, devedor, solicitacao })
      : await itau.createCobv(cfg, txid, { chave: row.pixKey, valor, vencimento, validadeAposVencimento: COBV_DAYS_AFTER_DUE, devedor: devedor!, solicitacao });
  } catch (e) {
    await db.feePixCharge.delete({ where: { id: reserved.id } }).catch(() => undefined);
    if (e instanceof itau.ItauPixError) throw new ConflictError(e.message);
    throw e;
  }
  let emv = cob.pixCopiaECola;
  if (!emv) emv = (await itau.getCobQr(cfg, kind, txid).catch(() => ({ emv: undefined }))).emv;
  if (!emv || !emv.startsWith("000201")) {
    await itau.removeCob(cfg, kind, txid).catch(() => undefined);
    await db.feePixCharge.delete({ where: { id: reserved.id } }).catch(() => undefined);
    throw new ConflictError("O Itaú criou a cobrança mas não devolveu o Pix Copia e Cola. A cobrança foi cancelada; tente de novo.");
  }
  const expiresAt = kind === "COB" ? new Date((cob.calendario?.criacao ? Date.parse(cob.calendario.criacao) : Date.now()) + (Number(cob.calendario?.expiracao ?? row.cobExpirationS) || COB_EXPIRATION_S) * 1000) : null;
  await db.feePixCharge.update({ where: { id: reserved.id }, data: { status: "PENDING", pixCopiaECola: emv, location: cob.location ?? cob.loc?.location ?? null, expiresAt } });
  await audit({ action: "finance.pix_itau_charge_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_entry", resourceId: entryId, metadata: { chargeId: reserved.id, txid, kind, value: valor }, meta: ctx.meta });
  return { id: reserved.id, txid };
}

export async function listPixCharges(ctx: TenantContext, entryId: string) {
  assertCan(ctx, "finance:read");
  const rows = await db.feePixCharge.findMany({ where: { organizationId: ctx.organizationId, entryId, status: { not: "CREATING" } }, orderBy: { createdAt: "desc" }, take: 20 });
  return Promise.all(rows.map(async (r) => ({
    id: r.id,
    txid: r.txid,
    kind: r.kind,
    status: r.status,
    value: m2(r.value),
    paidValue: r.paidValue ? m2(r.paidValue) : null,
    dueDate: r.dueDate ? dateToYmd(r.dueDate) : null,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    paidAt: r.paidAt?.toISOString() ?? null,
    pixCopiaECola: r.status === "PENDING" && r.pixCopiaECola ? r.pixCopiaECola : null,
    boletoLine: r.boletoLine,
    boletoOurNumber: r.boletoOurNumber,
    qrDataUrl: r.status === "PENDING" && r.pixCopiaECola ? await QRCode.toDataURL(r.pixCopiaECola, { errorCorrectionLevel: "M", margin: 1, width: 240 }) : null,
  })));
}

export async function cancelPixCharge(ctx: TenantContext, chargeId: string) {
  assertCan(ctx, "finance:write");
  const ch = await db.feePixCharge.findFirst({ where: { id: chargeId, organizationId: ctx.organizationId } });
  if (!ch) throw new NotFoundError("Cobrança não encontrada.");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  if (ch.kind === "BOLECODE") return cancelBolecode(ctx, row, ch);
  if (ch.status !== "PENDING") throw new ConflictError("Só dá para cancelar Pix em aberto.");
  // Antes de cancelar, confere se já foi pago (evita cancelar algo que o cliente acabou de pagar).
  const cob = await call(() => itau.getCob(cfg, ch.kind as "COB" | "COBV", ch.txid));
  if (cob.pix?.length) {
    await settleFromCob(row, ch, cob, "CHECK");
    throw new ConflictError("Este Pix já foi pago — a baixa foi feita agora.");
  }
  if (cob.status === "ATIVA") await call(() => itau.removeCob(cfg, ch.kind as "COB" | "COBV", ch.txid));
  await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "CANCELED", lastCheckedAt: new Date() } });
  await audit({ action: "finance.pix_itau_charge_cancel", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "fee_pix_charge", resourceId: ch.id, metadata: { txid: ch.txid }, meta: ctx.meta });
}

/** "Conferir agora": consulta a cobrança no Itaú e dá a baixa se já houver Pix. */
export async function checkPixCharge(ctx: TenantContext, chargeId: string) {
  assertCan(ctx, "finance:write");
  const ch = await db.feePixCharge.findFirst({ where: { id: chargeId, organizationId: ctx.organizationId } });
  if (!ch) throw new NotFoundError("Cobrança não encontrada.");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  if (ch.kind === "BOLECODE") return { status: await call(() => checkBolecode(row, ch, "CHECK")) };
  const cob = await call(() => itau.getCob(cfg, ch.kind as "COB" | "COBV", ch.txid));
  return { status: await applyCob(row, ch, cob, "CHECK") };
}

// ---------------- baixa (núcleo comum de webhook, conferência e "conferir agora") ----------------
export type Source = "WEBHOOK" | "RECONCILE" | "CHECK";

export async function notifyAdmins(orgId: string, title: string, link: string, key: string) {
  const admins = await moneyAlertRecipients(orgId);
  await notify(admins.map((userId) => ({ organizationId: orgId, userId, kind: "finance", title, link, dedupeKey: `${key}:${userId}` })));
}

/**
 * Dá a baixa de UM pagamento recebido (dados vindos da API do Itaú). Idempotente pelo identificador (endToEndId do
 * Pix; no boleto pago pelo código de barras, "BOLETO-" + nosso número).
 */
export async function settlePix(cfgRow: FeeItauPixConfig, ch: FeePixCharge, pix: itau.PixRecebido, source: Source, via: "PIX" | "BOLETO" = "PIX"): Promise<"paid" | "duplicate" | "recorded_only"> {
  const orgId = cfgRow.organizationId;
  if (via === "PIX" && pix.txid && pix.txid !== ch.txid) throw new Error("Pix não pertence a esta cobrança (txid diferente).");
  const received = toCents(String(pix.valor));
  if (received === null || received <= 0n) throw new Error("Valor do Pix inválido na resposta do Itaú.");
  const paidAt = Number.isNaN(Date.parse(pix.horario)) ? new Date() : new Date(pix.horario);
  if (!cfgRow.accountId) {
    logger.error("pix_itau.no_account", { orgId });
    throw new Error("Conta de baixa não configurada.");
  }
  if (await db.feePixReceipt.findUnique({ where: { e2eId: pix.endToEndId }, select: { id: true } })) return "duplicate";
  let outcome: "paid" | "recorded_only";
  try {
    outcome = await db.$transaction(async (tx) => {
    // o índice único em e2e_id é a trava: um segundo aviso simultâneo falha aqui e a transação inteira volta
    await tx.feePixReceipt.create({ data: { organizationId: orgId, chargeId: ch.id, e2eId: pix.endToEndId, value: fromCents(received), paidAt, source } });
    await tx.$executeRaw`SELECT id FROM finance_entries WHERE id = ${ch.entryId}::uuid FOR UPDATE`;
    const entry = await tx.financeEntry.findFirst({ where: { id: ch.entryId, organizationId: orgId }, select: { amount: true, paidAmount: true, status: true } });
    const totals = await tx.feePixReceipt.aggregate({ where: { chargeId: ch.id }, _sum: { value: true } });
    await tx.feePixCharge.update({ where: { id: ch.id }, data: { status: "PAID", paidAt, paidValue: totals._sum.value ?? fromCents(received), lastCheckedAt: new Date() } });
    const remaining = entry ? cents(entry.amount) - cents(entry.paidAmount) : 0n;
    if (!entry || entry.status === "CANCELED" || remaining <= 0n) {
      await audit({ action: "finance.pix_itau_paid_unapplied", organizationId: orgId, resourceType: "fee_pix_charge", resourceId: ch.id, metadata: { e2eId: pix.endToEndId, amount: fromCents(received), entryStatus: entry?.status ?? null, source }, meta: undefined }, tx);
      return "recorded_only" as const;
    }
    const pay = received < remaining ? received : remaining;
    const amt = fromCents(pay);
    await tx.$executeRaw`UPDATE finance_entries SET paid_amount = paid_amount + ${amt}::numeric,
      status = CASE WHEN paid_amount + ${amt}::numeric >= amount THEN 'PAID'::"FinanceEntryStatus" ELSE 'PARTIAL'::"FinanceEntryStatus" END, updated_at = now()
      WHERE id = ${ch.entryId}::uuid AND organization_id = ${orgId}::uuid`;
    const payment = await tx.financePayment.create({ data: { organizationId: orgId, entryId: ch.entryId, accountId: cfgRow.accountId!, amount: amt, paidOn: ymdToDate(todayYmd("America/Sao_Paulo", paidAt)), method: via, note: via === "BOLETO" ? `Baixa automática boleto Itaú (nosso número ${ch.boletoOurNumber ?? "—"})` : `Baixa automática ${ch.kind === "BOLECODE" ? "Pix do boleto" : "Pix"} Itaú (txid ${ch.txid}, E2E ${pix.endToEndId})`, createdById: null }, select: { id: true } });
    await tx.feePixReceipt.update({ where: { e2eId: pix.endToEndId }, data: { paymentId: payment.id } });
    await syncCommissions(tx, orgId, ch.entryId, null);
    await audit({ action: via === "BOLETO" ? "finance.boleto_itau_paid" : "finance.pix_itau_paid", organizationId: orgId, resourceType: "finance_entry", resourceId: ch.entryId, metadata: { chargeId: ch.id, txid: ch.txid, e2eId: pix.endToEndId, amount: amt, received: fromCents(received), source }, meta: undefined }, tx);
    return received === pay ? ("paid" as const) : ("recorded_only" as const);
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return "duplicate";
    throw e;
  }
  await warnOpenCharges(orgId, ch.entryId, null);
  if (outcome === "recorded_only" || (outcome === "paid" && received !== cents(ch.value))) {
    await notifyAdmins(orgId, via === "BOLETO" ? "Boleto Itaú pago com valor diferente do esperado (ou lançamento já quitado/cancelado): confira a baixa" : "Pix Itaú recebido com valor diferente do esperado (ou lançamento já quitado/cancelado): confira a baixa", `/financeiro/lancamentos/${ch.entryId}`, `pixdiff:${pix.endToEndId}`);
  }
  return outcome;
}

export async function settleFromCob(cfgRow: FeeItauPixConfig, ch: FeePixCharge, cob: itau.CobResponse, source: Source) {
  let any = false;
  for (const p of cob.pix ?? []) {
    if (!p?.endToEndId) continue;
    const r = await settlePix(cfgRow, ch, { ...p, txid: p.txid ?? ch.txid }, source);
    if (r !== "duplicate") any = true;
  }
  return any;
}

/** Aplica o estado da cobrança consultada no Itaú. */
async function applyCob(cfgRow: FeeItauPixConfig, ch: FeePixCharge, cob: itau.CobResponse, source: Source): Promise<string> {
  if (cob.txid && cob.txid !== ch.txid) throw new Error("Resposta do Itaú com txid diferente.");
  if (cob.pix?.length) {
    await settleFromCob(cfgRow, ch, cob, source);
    return "PAID";
  }
  const now = new Date();
  if (cob.status === "REMOVIDA_PELO_PSP" || cob.status === "REMOVIDA_PELO_USUARIO_RECEBEDOR") {
    if (ch.status === "PENDING") await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "CANCELED", lastCheckedAt: now } });
    return "CANCELED";
  }
  const expired = ch.kind === "COB"
    ? !!ch.expiresAt && ch.expiresAt.getTime() < now.getTime()
    : !!ch.dueDate && addDays(dateToYmd(ch.dueDate), COBV_DAYS_AFTER_DUE) < todayYmd("America/Sao_Paulo", now);
  if (expired && ch.status === "PENDING") {
    await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "EXPIRED", lastCheckedAt: now } });
    return "EXPIRED";
  }
  await db.feePixCharge.update({ where: { id: ch.id }, data: { lastCheckedAt: now } });
  return ch.status;
}

// ---------------- webhook do Itaú ----------------
export class PixWebhookAuthError extends Error {}

const E2E_RE = /^[A-Za-z0-9]{20,64}$/;

/**
 * Aviso do Itaú (POST {webhookUrl}/pix com {pix:[{endToEndId, txid, valor, horario}]}).
 * Autentica pelo segredo do caminho; depois CONFIRMA cada Pix na API do Itaú (mTLS) e só baixa com os dados de lá.
 * Erro de comunicação com o Itaú → lança (a rota responde 5xx e o Itaú reenvia; a conferência periódica também cobre).
 */
export async function handleItauPixWebhook(orgId: string, token: string | null, body: unknown): Promise<{ status: string; paid: number; ignored: number }> {
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: orgId } });
  const given = Buffer.from(token ?? "");
  const want = Buffer.from(row?.webhookToken ?? "");
  if (!row || given.length === 0 || given.length !== want.length || !timingSafeEqual(given, want)) throw new PixWebhookAuthError();
  await db.feeItauPixConfig.update({ where: { organizationId: orgId }, data: { webhookLastAt: new Date() } });
  if (!row.enabled && !row.boletoEnabled) return { status: "ignored_disabled", paid: 0, ignored: 0 };
  const list = (body as { pix?: unknown } | null)?.pix;
  if (!Array.isArray(list)) return { status: "ignored_no_pix", paid: 0, ignored: 0 };
  const cfg = toClientCfg(row);
  let paid = 0;
  let ignored = 0;
  for (const item of list.slice(0, 50)) {
    const e2e = (item as { endToEndId?: unknown })?.endToEndId;
    if (typeof e2e !== "string" || !E2E_RE.test(e2e)) { ignored++; continue; }
    if (await db.feePixReceipt.findUnique({ where: { e2eId: e2e }, select: { id: true } })) { ignored++; continue; }
    let confirmed: itau.PixRecebido;
    try {
      confirmed = await itau.getPix(cfg, e2e);
    } catch (e) {
      if (e instanceof itau.ItauPixError && e.status === 404) { ignored++; logger.warn("pix_itau.webhook_unconfirmed", { orgId }); continue; }
      throw e;
    }
    if (!confirmed?.endToEndId || confirmed.endToEndId !== e2e || !confirmed.txid) { ignored++; continue; }
    const ch = await db.feePixCharge.findFirst({ where: { organizationId: orgId, txid: confirmed.txid } });
    if (!ch) { ignored++; continue; } // Pix na chave do escritório, mas não é de cobrança do LegalOS
    const r = await settlePix(row, ch, confirmed, "WEBHOOK");
    if (r === "duplicate") ignored++;
    else paid++;
  }
  return { status: "ok", paid, ignored };
}

// ---------------- conferência periódica ----------------
/** Consulta no Itaú as cobranças em aberto (o webhook pode ter falhado) e limpa reservas que não chegaram ao Itaú. */
export async function reconcileItauPix(opts: { organizationId?: string; olderThanMs?: number; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const olderThan = new Date(now.getTime() - (opts.olderThanMs ?? 60_000));
  const configs = await db.feeItauPixConfig.findMany({ where: { OR: [{ enabled: true }, { boletoEnabled: true }], ...(opts.organizationId ? { organizationId: opts.organizationId } : {}) } });
  const report = { orgs: 0, checked: 0, paid: 0, expired: 0, canceled: 0, errors: 0 };
  for (const row of configs) {
    report.orgs++;
    let cfg: itau.ItauPixConfig;
    try { cfg = toClientCfg(row); } catch (e) { report.errors++; logger.error("pix_itau.reconcile_config", { orgId: row.organizationId, error: e instanceof Error ? e.message : String(e) }); continue; }
    // reservas presas (o processo caiu entre reservar e gravar a resposta do Itaú)
    const stale = await db.feePixCharge.findMany({ where: { organizationId: row.organizationId, status: "CREATING", createdAt: { lt: new Date(now.getTime() - 10 * 60_000) } }, take: 20 });
    for (const s of stale) {
      try {
        if (s.kind === "BOLECODE") { await settleCreatingBolecode(row, s); continue; }
        const cob = await itau.getCob(cfg, s.kind as "COB" | "COBV", s.txid);
        if (cob.pixCopiaECola) await db.feePixCharge.update({ where: { id: s.id }, data: { status: "PENDING", pixCopiaECola: cob.pixCopiaECola } });
        else await itau.removeCob(cfg, s.kind as "COB" | "COBV", s.txid).then(() => db.feePixCharge.delete({ where: { id: s.id } }));
      } catch (e) {
        if (e instanceof itau.ItauPixError && e.status === 404) await db.feePixCharge.delete({ where: { id: s.id } });
        else report.errors++;
      }
    }
    const pending = await db.feePixCharge.findMany({ where: { organizationId: row.organizationId, status: "PENDING", createdAt: { lt: olderThan } }, orderBy: [{ lastCheckedAt: { sort: "asc", nulls: "first" } }], take: 100 });
    for (const ch of pending) {
      report.checked++;
      try {
        const st = ch.kind === "BOLECODE" ? await checkBolecode(row, ch, "RECONCILE") : await applyCob(row, ch, await itau.getCob(cfg, ch.kind as "COB" | "COBV", ch.txid), "RECONCILE");
        if (st === "PAID") report.paid++;
        else if (st === "EXPIRED") report.expired++;
        else if (st === "CANCELED") report.canceled++;
      } catch (e) {
        report.errors++;
        logger.error("pix_itau.reconcile_failed", { orgId: row.organizationId, chargeId: ch.id, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  return report;
}

// ---------------- atalho "Cobrar no Pix" (lista de lançamentos e processo) ----------------
/**
 * Para cada lançamento, diz se dá para cobrar no Pix Itaú com um clique (`can`) e se já há Pix em aberto (`openPix`).
 * Devolve mapa vazio quando o Pix Itaú está desligado ou a pessoa não pode lançar no financeiro.
 */
export async function pixQuickChargeInfo(ctx: TenantContext, entries: { id: string; kind: string; status: string; clientId: string | null }[]): Promise<Record<string, { can: boolean; openPix: boolean }>> {
  if (!entries.length || !can(ctx, "finance:write") || !(await isItauPixEnabled(ctx.organizationId))) return {};
  const ids = entries.map((e) => e.id);
  const open = await db.feePixCharge.findMany({ where: { organizationId: ctx.organizationId, entryId: { in: ids }, status: "PENDING" }, select: { entryId: true } });
  const withOpen = new Set(open.map((o) => o.entryId));
  const out: Record<string, { can: boolean; openPix: boolean }> = {};
  for (const e of entries) {
    const eligible = e.kind === "RECEIVABLE" && (e.status === "OPEN" || e.status === "PARTIAL") && !!e.clientId;
    if (eligible) out[e.id] = { can: true, openPix: withOpen.has(e.id) };
  }
  return out;
}
