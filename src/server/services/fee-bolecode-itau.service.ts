import type { FeeItauPixConfig, FeePixCharge } from "@prisma/client";
import { barcodeFromLine, isValidBarcode, isValidLine } from "@/lib/boleto/febraban";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { fromCents, toCents } from "@/lib/finance/money";
import { logger } from "@/lib/logging/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import * as itau from "@/lib/pix/itau";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { call, loadConfig, settleFromCob, settlePix, toClientCfg, type Source } from "./fee-pix-itau.service";

/**
 * Boleto Itaú com QR Pix (bolecode) para honorários, na mesma conexão do Pix Itaú (token, certificado e chave Pix).
 * - Emissão só quando uma pessoa clica, a partir de um lançamento a receber com cliente completo (CPF/CNPJ e endereço).
 * - Baixa automática: pago por Pix, o aviso do Itaú na chave do escritório já dá a baixa (o QR do boleto tem txid);
 *   pago pelo código de barras, a conferência periódica consulta o boleto no Itaú. Cada boleto dá UMA baixa só.
 * - Cancelar = baixa do boleto no Itaú (antes, confere se já foi pago).
 */

const cents = (d: { toString(): string } | null | undefined) => (d == null ? 0n : (toCents(d.toString()) ?? 0n));
const OPEN_STATUSES = ["CREATING", "PENDING"];
/** Pagador fictício da simulação (não registra boleto). CPF de teste válido. */
const TEST_PAYER: itau.BolecodePayer = { name: "TESTE LEGALOS", document: "52998224725", street: "PRACA DA SE 1", district: "SE", city: "SAO PAULO", state: "SP", zip: "01001000" };

export function boletoUrls(row: FeeItauPixConfig): itau.BoletoUrls {
  const d = row.sandbox ? itau.ITAU_BOLETO_URLS.sandbox : itau.ITAU_BOLETO_URLS.prod;
  return { bolecode: row.boletoBolecodeUrl ?? d.bolecode, consulta: row.boletoQueryUrl ?? d.consulta, cobranca: row.boletoCashUrl ?? d.cobranca };
}

const ref = (row: FeeItauPixConfig, ourNumber: string) => ({ beneficiaryId: row.beneficiaryId ?? "", wallet: row.boletoWallet, ourNumber });

// ---------------- configuração ----------------
export async function getBolecodeStatus(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  const b = row?.beneficiaryId ?? "";
  return {
    available: !!row,
    enabled: !!row?.boletoEnabled,
    agency: b.slice(0, 4),
    account: b.slice(4, 11),
    dac: b.slice(11, 12),
    wallet: row?.boletoWallet ?? "109",
    finePct: row ? Number(row.boletoFinePct) : 2,
    interestPct: row ? Number(row.boletoInterestPct) : 1,
    nextNumber: row?.boletoNextNumber ?? 1,
    bolecodeUrl: row?.boletoBolecodeUrl ?? null,
    queryUrl: row?.boletoQueryUrl ?? null,
    cashUrl: row?.boletoCashUrl ?? null,
    testedAt: row?.boletoTestedAt ?? null,
    sandbox: row?.sandbox ?? true,
    defaults: itau.ITAU_BOLETO_URLS,
  };
}

export type BolecodeConfigInput = { agency: string; account: string; dac: string; wallet: string; finePct: number; interestPct: number; nextNumber?: number | null; bolecodeUrl?: string; queryUrl?: string; cashUrl?: string };

function httpsUrlOrNull(v: string | undefined, field: string): string | null {
  const t = v?.trim();
  if (!t) return null;
  let u: URL;
  try { u = new URL(t); } catch { throw new ValidationError("Endereço inválido.", { [field]: ["Endereço inválido."] }); }
  if (u.protocol !== "https:") throw new ValidationError("O endereço precisa começar com https://", { [field]: ["Use https://"] });
  return u.toString().replace(/\/+$/, "");
}

export async function saveBolecodeConfig(ctx: TenantContext, input: BolecodeConfigInput) {
  assertCan(ctx, "finance:manage");
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) throw new ConflictError("Configure primeiro a conexão Pix Itaú (credenciais e certificado): o boleto usa a mesma conexão.");
  const agency = input.agency.replace(/\D/g, "");
  const account = input.account.replace(/\D/g, "");
  const dac = input.dac.replace(/\D/g, "");
  if (agency.length !== 4) throw new ValidationError("A agência tem 4 dígitos.", { agency: ["4 dígitos."] });
  if (account.length < 1 || account.length > 7) throw new ValidationError("A conta tem até 7 dígitos (sem o dígito).", { account: ["Até 7 dígitos."] });
  if (dac.length !== 1) throw new ValidationError("Informe o dígito (DAC) da conta.", { dac: ["1 dígito."] });
  const wallet = input.wallet.replace(/\D/g, "");
  if (wallet.length !== 3) throw new ValidationError("A carteira tem 3 dígitos (normalmente 109).", { wallet: ["3 dígitos."] });
  for (const [k, v, max] of [["finePct", input.finePct, 2], ["interestPct", input.interestPct, 1]] as const) {
    if (!Number.isFinite(v) || v < 0 || v > max) throw new ValidationError(k === "finePct" ? "A multa vai de 0% a 2% (limite do Código de Defesa do Consumidor)." : "Os juros vão de 0% a 1% ao mês.", { [k]: ["Fora do limite."] });
  }
  const beneficiaryId = `${agency}${account.padStart(7, "0")}${dac}`;
  const next = input.nextNumber == null ? undefined : Math.trunc(input.nextNumber);
  if (next !== undefined) {
    if (!(next >= 1 && next <= 99_999_999)) throw new ValidationError("O próximo nosso número vai de 1 a 99999999.", { nextNumber: ["Inválido."] });
    if (next < row.boletoNextNumber) throw new ValidationError(`O nosso número não pode voltar: o próximo já é ${row.boletoNextNumber}.`, { nextNumber: ["Não pode diminuir."] });
  }
  const urls = { boletoBolecodeUrl: httpsUrlOrNull(input.bolecodeUrl, "bolecodeUrl"), boletoQueryUrl: httpsUrlOrNull(input.queryUrl, "queryUrl"), boletoCashUrl: httpsUrlOrNull(input.cashUrl, "cashUrl") };
  const changed = row.beneficiaryId !== beneficiaryId || row.boletoWallet !== wallet || row.boletoBolecodeUrl !== urls.boletoBolecodeUrl || row.boletoQueryUrl !== urls.boletoQueryUrl || row.boletoCashUrl !== urls.boletoCashUrl;
  await db.feeItauPixConfig.update({
    where: { organizationId: ctx.organizationId },
    data: {
      beneficiaryId, boletoWallet: wallet, boletoFinePct: input.finePct, boletoInterestPct: input.interestPct, ...urls, updatedById: ctx.userId,
      ...(next !== undefined ? { boletoNextNumber: next } : {}),
      // conta ou endereços mudaram: desliga e pede para testar de novo
      ...(changed ? { boletoEnabled: false, boletoTestedAt: null } : {}),
    },
  });
  await audit({ action: "finance.boleto_itau_config", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { wallet, finePct: input.finePct, interestPct: input.interestPct, customUrls: Object.values(urls).some(Boolean) }, meta: ctx.meta });
}

/** Simulação no Itaú (etapa "simulacao"): valida credenciais, conta e produto sem registrar boleto. */
export async function testBolecode(ctx: TenantContext) {
  assertCan(ctx, "finance:manage");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  if (!row.beneficiaryId) throw new ConflictError("Informe agência, conta e dígito antes de testar.");
  const today = todayYmd(ctx.timezone);
  const r = await call(() => itau.createBolecode(cfg, boletoUrls(row), {
    stage: "simulacao", beneficiaryId: row.beneficiaryId!, wallet: row.boletoWallet, ourNumber: String(row.boletoNextNumber).padStart(8, "0"), yourNumber: "TESTE",
    valueCents: 100n, issueDate: today, dueDate: addDays(today, 5), pixKey: row.pixKey, payer: TEST_PAYER, finePct: Number(row.boletoFinePct), interestPctMonth: Number(row.boletoInterestPct),
  }));
  await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { boletoTestedAt: new Date() } });
  await audit({ action: "finance.boleto_itau_test", organizationId: ctx.organizationId, userId: ctx.userId, metadata: { status: r.status }, meta: ctx.meta });
  return { ok: true as const, line: r.result.line };
}

export async function setBolecodeEnabled(ctx: TenantContext, on: boolean) {
  assertCan(ctx, "finance:manage");
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId } });
  if (!row) throw new ConflictError("Configure a conexão Pix Itaú antes.");
  if (on && !row.beneficiaryId) throw new ConflictError("Informe agência, conta e dígito antes de ligar.");
  if (on && !row.accountId) throw new ConflictError("Escolha a conta de baixa (na configuração do Pix Itaú) antes de ligar.");
  if (on && !row.sandbox && !row.certEnc) throw new ConflictError("Em produção o certificado do Itaú é obrigatório.");
  if (on && !row.boletoTestedAt) throw new ConflictError("Faça o teste (simulação no Itaú) antes de ligar.");
  await db.feeItauPixConfig.update({ where: { organizationId: ctx.organizationId }, data: { boletoEnabled: on, updatedById: ctx.userId } });
  await audit({ action: on ? "finance.boleto_itau_on" : "finance.boleto_itau_off", organizationId: ctx.organizationId, userId: ctx.userId, meta: ctx.meta });
}

export async function isBolecodeEnabled(orgId: string): Promise<boolean> {
  const row = await db.feeItauPixConfig.findUnique({ where: { organizationId: orgId }, select: { boletoEnabled: true, beneficiaryId: true } });
  return !!row?.boletoEnabled && !!row.beneficiaryId;
}

// ---------------- emissão ----------------
type ClientForBoleto = { name: string; document: string | null; addressStreet: string | null; addressNumber: string | null; addressComplement: string | null; addressDistrict: string | null; addressCity: string | null; addressState: string | null; addressZip: string | null };

/** O que falta no cadastro do cliente para o Itaú aceitar o boleto (lista vazia = pode emitir). */
export function payerProblems(c: ClientForBoleto): string[] {
  const out: string[] = [];
  const doc = (c.document ?? "").replace(/\D/g, "");
  if (doc.length !== 11 && doc.length !== 14) out.push("CPF ou CNPJ");
  if (!c.addressStreet?.trim()) out.push("rua");
  if (!c.addressDistrict?.trim()) out.push("bairro");
  if (!c.addressCity?.trim()) out.push("cidade");
  if (!/^[A-Za-z]{2}$/.test(c.addressState?.trim() ?? "")) out.push("UF");
  if ((c.addressZip ?? "").replace(/\D/g, "").length !== 8) out.push("CEP");
  return out;
}

const payerOf = (c: ClientForBoleto): itau.BolecodePayer => ({
  name: c.name,
  document: c.document ?? "",
  street: [c.addressStreet, c.addressNumber, c.addressComplement].map((x) => x?.trim()).filter(Boolean).join(" "),
  district: c.addressDistrict ?? "",
  city: c.addressCity ?? "",
  state: c.addressState ?? "",
  zip: c.addressZip ?? "",
});

export async function createBolecodeCharge(ctx: TenantContext, entryId: string) {
  assertCan(ctx, "finance:write");
  const { row, cfg } = await loadConfig(ctx.organizationId, { requireEnabled: false });
  if (!row.boletoEnabled || !row.beneficiaryId) throw new ConflictError("O boleto Itaú está desligado. Ligue em Financeiro → Cobrança.");
  const entry = await db.financeEntry.findFirst({ where: { id: entryId, organizationId: ctx.organizationId, kind: "RECEIVABLE" } });
  if (!entry) throw new NotFoundError("Lançamento a receber não encontrado.");
  if (entry.status !== "OPEN" && entry.status !== "PARTIAL") throw new ConflictError("Só dá para cobrar lançamento em aberto.");
  if (!entry.clientId) throw new ValidationError("O lançamento precisa ter um cliente para gerar o boleto.");
  const client = await db.client.findFirst({
    where: { id: entry.clientId, organizationId: ctx.organizationId, deletedAt: null },
    select: { id: true, name: true, document: true, addressStreet: true, addressNumber: true, addressComplement: true, addressDistrict: true, addressCity: true, addressState: true, addressZip: true },
  });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const missing = payerProblems(client);
  if (missing.length) throw new ValidationError(`Para emitir o boleto, complete no cadastro do cliente: ${missing.join(", ")}.`, { client: missing });
  const remaining = cents(entry.amount) - cents(entry.paidAmount);
  if (remaining <= 0n) throw new ConflictError("Não há saldo a cobrar.");
  if (remaining < 100n) throw new ValidationError("O boleto precisa ser de pelo menos R$ 1,00.");
  const today = todayYmd(ctx.timezone);
  const due = dateToYmd(entry.dueDate);
  const dueDate = due < today ? today : due;

  // Reserva o nosso número e a vaga do lançamento antes de chamar o Itaú (um boleto/Pix aberto por lançamento).
  const reserved = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM finance_entries WHERE id = ${entryId}::uuid FOR UPDATE`;
    const open = await tx.feePixCharge.findFirst({ where: { organizationId: ctx.organizationId, entryId, status: { in: OPEN_STATUSES } }, select: { id: true, kind: true } });
    if (open) return { conflict: open.kind } as const;
    const other = await tx.feeCharge.findFirst({ where: { organizationId: ctx.organizationId, entryId, status: { in: ["CREATING", "PENDING", "OVERDUE"] } }, select: { id: true } });
    if (other) throw new ConflictError("Já existe um boleto ou Pix do Asaas em aberto (ou vencido) para este lançamento. Cancele-o antes de gerar o boleto.");
    const [n] = await tx.$queryRaw<{ n: number }[]>`UPDATE fee_itau_pix_configs SET boleto_next_number = boleto_next_number + 1 WHERE organization_id = ${ctx.organizationId}::uuid RETURNING boleto_next_number - 1 AS n`;
    if (!n || n.n > 99_999_999) throw new ConflictError("Os nossos números do boleto acabaram. Fale com o Itaú.");
    const ourNumber = String(n.n).padStart(8, "0");
    const charge = await tx.feePixCharge.create({
      data: { organizationId: ctx.organizationId, entryId, clientId: client.id, txid: itau.newTxid(), kind: "BOLECODE", value: fromCents(remaining), dueDate: ymdToDate(dueDate), status: "CREATING", pixCopiaECola: "", boletoOurNumber: ourNumber, createdById: ctx.userId },
      select: { id: true },
    });
    return { id: charge.id, ourNumber } as const;
  });
  if ("conflict" in reserved) throw new ConflictError(reserved.conflict === "BOLECODE" ? "Já existe um boleto em aberto para este lançamento. Cancele-o antes de gerar outro." : "Já existe um Pix em aberto para este lançamento. Cancele-o antes de gerar o boleto.");

  let r: Awaited<ReturnType<typeof itau.createBolecode>>;
  try {
    r = await itau.createBolecode(cfg, boletoUrls(row), {
      stage: "efetivacao", beneficiaryId: row.beneficiaryId, wallet: row.boletoWallet, ourNumber: reserved.ourNumber, yourNumber: reserved.ourNumber,
      valueCents: remaining, issueDate: today, dueDate, pixKey: row.pixKey, payer: payerOf(client), finePct: Number(row.boletoFinePct), interestPctMonth: Number(row.boletoInterestPct),
      message: `Honorarios - ${entry.description}`,
    });
  } catch (e) {
    if (e instanceof itau.ItauPixError && e.status === 0) {
      // sem resposta: o boleto pode ter sido registrado. A conferência periódica consulta pelo nosso número.
      logger.warn("boleto_itau.create_no_answer", { orgId: ctx.organizationId, chargeId: reserved.id });
      throw new ConflictError("O Itaú não respondeu a tempo. Em alguns minutos o sistema confere se o boleto foi registrado e ele aparece aqui. Não gere outro antes disso.");
    }
    await db.feePixCharge.delete({ where: { id: reserved.id } }).catch(() => undefined);
    if (e instanceof itau.ItauPixError) throw new ConflictError(e.message);
    throw e;
  }
  const res = r.result;
  const line = res.line && isValidLine(res.line) ? res.line : null;
  const barcode = res.barcode && isValidBarcode(res.barcode) ? res.barcode : line ? barcodeFromLine(line) : null;
  if (!line) {
    // registrado (202/sem linha): a conferência busca a linha digitável depois
    logger.warn("boleto_itau.create_without_line", { orgId: ctx.organizationId, chargeId: reserved.id, status: r.status });
    throw new ConflictError("O Itaú recebeu o boleto mas ainda não devolveu a linha digitável. Em alguns minutos ele aparece aqui; não gere outro antes disso.");
  }
  const txid = res.txid && itau.isTxid(res.txid) ? res.txid : undefined;
  await db.feePixCharge.update({
    where: { id: reserved.id },
    data: { status: "PENDING", ...(txid ? { txid } : {}), pixCopiaECola: res.emv?.startsWith("000201") ? res.emv : "", boletoLine: line, boletoBarcode: barcode, boletoId: res.boletoId },
  });
  await audit({ action: "finance.boleto_itau_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_entry", resourceId: entryId, metadata: { chargeId: reserved.id, ourNumber: reserved.ourNumber, value: fromCents(remaining), dueDate, pix: !!res.emv }, meta: ctx.meta });
  return { id: reserved.id, ourNumber: reserved.ourNumber };
}

// ---------------- conferência, baixa e cancelamento ----------------
/** Consulta o boleto (e o Pix do QR) no Itaú e dá a baixa se foi pago. Devolve o status final da cobrança. */
export async function checkBolecode(row: FeeItauPixConfig, ch: FeePixCharge, source: Source): Promise<string> {
  const cfg = toClientCfg(row);
  const now = new Date();
  // 1) Pix do QR (a baixa sai com o endToEndId do Pix)
  if (ch.pixCopiaECola) {
    const cob = await itau.getCob(cfg, "COBV", ch.txid).catch(() => null);
    if (cob?.pix?.length) {
      await settleFromCob(row, ch, cob, source);
      return "PAID";
    }
  }
  // 2) boleto pelo código de barras
  if (!ch.boletoOurNumber) return ch.status;
  const sit = await itau.queryBoleto(cfg, boletoUrls(row), ref(row, ch.boletoOurNumber));
  if (sit.paid) {
    const value = sit.paidCents && sit.paidCents > 0n ? sit.paidCents : cents(ch.value);
    await settlePix(row, ch, { endToEndId: `BOLETO-${ch.boletoOurNumber}`, valor: fromCents(value), horario: sit.paidOn ? `${sit.paidOn}T12:00:00-03:00` : now.toISOString() }, source, "BOLETO");
    return "PAID";
  }
  if (sit.writtenOff && ch.status !== "PAID") {
    await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "CANCELED", lastCheckedAt: now } });
    return "CANCELED";
  }
  await db.feePixCharge.update({ where: { id: ch.id }, data: { lastCheckedAt: now, ...(!ch.boletoLine && sit.line && isValidLine(sit.line) ? { boletoLine: sit.line, boletoBarcode: sit.barcode && isValidBarcode(sit.barcode) ? sit.barcode : barcodeFromLine(sit.line) } : {}) } });
  return ch.status;
}

/** Reserva presa (sem resposta do Itaú na emissão): se o boleto existe lá, passa a valer; se não, libera. */
export async function settleCreatingBolecode(row: FeeItauPixConfig, ch: FeePixCharge): Promise<"kept" | "dropped" | "waiting"> {
  if (!ch.boletoOurNumber) { await db.feePixCharge.delete({ where: { id: ch.id } }); return "dropped"; }
  const sit = await itau.queryBoleto(toClientCfg(row), boletoUrls(row), ref(row, ch.boletoOurNumber));
  if (sit.found && sit.line && isValidLine(sit.line)) {
    await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "PENDING", boletoLine: sit.line, boletoBarcode: sit.barcode && isValidBarcode(sit.barcode) ? sit.barcode : barcodeFromLine(sit.line), lastCheckedAt: new Date() } });
    return "kept";
  }
  if (!sit.found && ch.createdAt.getTime() < Date.now() - 60 * 60_000) { await db.feePixCharge.delete({ where: { id: ch.id } }); return "dropped"; }
  return "waiting";
}

export async function cancelBolecode(ctx: TenantContext, row: FeeItauPixConfig, ch: FeePixCharge) {
  if (ch.status !== "PENDING") throw new ConflictError("Só dá para cancelar boleto em aberto.");
  const st = await call(() => checkBolecode(row, ch, "CHECK"));
  if (st === "PAID") throw new ConflictError("Este boleto já foi pago — a baixa foi feita agora.");
  if (st !== "CANCELED") await call(() => itau.writeOffBoleto(toClientCfg(row), boletoUrls(row), ref(row, ch.boletoOurNumber!)));
  await db.feePixCharge.update({ where: { id: ch.id }, data: { status: "CANCELED", lastCheckedAt: new Date() } });
  await audit({ action: "finance.boleto_itau_cancel", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "fee_pix_charge", resourceId: ch.id, metadata: { ourNumber: ch.boletoOurNumber }, meta: ctx.meta });
}

// ---------------- boleto para imprimir ----------------
export async function getBolecodeForPrint(ctx: TenantContext, chargeId: string) {
  assertCan(ctx, "finance:read");
  const ch = await db.feePixCharge.findFirst({ where: { id: chargeId, organizationId: ctx.organizationId, kind: "BOLECODE", status: { not: "CREATING" } } });
  if (!ch || !ch.boletoLine) throw new NotFoundError("Boleto não encontrado.");
  const [org, client, entry, cfg] = await Promise.all([
    db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { name: true } }),
    db.client.findFirst({ where: { id: ch.clientId, organizationId: ctx.organizationId }, select: { name: true, document: true, addressStreet: true, addressNumber: true, addressComplement: true, addressDistrict: true, addressCity: true, addressState: true, addressZip: true } }),
    db.financeEntry.findFirst({ where: { id: ch.entryId, organizationId: ctx.organizationId }, select: { description: true, issueDate: true } }),
    db.feeItauPixConfig.findUnique({ where: { organizationId: ctx.organizationId }, select: { beneficiaryId: true, boletoWallet: true, pixKey: true, boletoFinePct: true, boletoInterestPct: true } }),
  ]);
  return {
    id: ch.id,
    entryId: ch.entryId,
    status: ch.status,
    value: fromCents(cents(ch.value)),
    dueDate: ch.dueDate ? dateToYmd(ch.dueDate) : null,
    createdAt: ch.createdAt,
    line: ch.boletoLine,
    barcode: ch.boletoBarcode ?? barcodeFromLine(ch.boletoLine),
    ourNumber: ch.boletoOurNumber,
    pix: ch.status === "PENDING" && ch.pixCopiaECola ? ch.pixCopiaECola : null,
    beneficiary: { name: org.name, agency: cfg?.beneficiaryId?.slice(0, 4) ?? "", account: cfg?.beneficiaryId ? `${cfg.beneficiaryId.slice(4, 11).replace(/^0+(?=\d)/, "")}-${cfg.beneficiaryId.slice(11)}` : "", wallet: cfg?.boletoWallet ?? "109", pixKey: cfg?.pixKey ?? "" },
    finePct: cfg ? Number(cfg.boletoFinePct) : 0,
    interestPct: cfg ? Number(cfg.boletoInterestPct) : 0,
    payer: client,
    description: entry?.description ?? "",
  };
}
