import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, formatYmd, isYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { CODE } from "@/lib/finance/chart";
import { fromCents, toCents } from "@/lib/finance/money";
import { percentLabel, percentOfCents, settlementMessage, settlementNet, type SettlementExpense } from "@/lib/finance/acerto";
import { moneyInWords } from "@/lib/format/extenso";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { renderLetterPdf, type PdfBlock } from "@/lib/reports/letter-pdf";
import { formatMoneyBR, parseMoneyBR } from "@/lib/validation/money";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility, hiddenCaseIds } from "./case.service";
import { isUniqueViolation } from "./db-errors";
import { recordExport } from "./export.service";
import { ensureChart, thirdPartyReceive, thirdPartyRetainFee, thirdPartyTransfer } from "./ledger.service";
import { resolveLetterhead } from "./letterhead.service";
import { warnOpenCharges } from "./open-charges.service";

/**
 * Acerto de contas do alvará: valor liberado (digitado), honorários, despesas e líquido do cliente. Ao conferir, os
 * movimentos entram no dinheiro de terceiros numa única transação. O Pix é feito no banco por uma pessoa, que depois
 * registra o repasse. Nada é enviado ao cliente pelo sistema.
 */

export type SettlementInput = {
  requestKey: string; clientId: string; caseId?: string; contractId?: string; gross: string; fee: string;
  expenses: SettlementExpense[]; date: string; accountId?: string; alreadyReceived?: boolean; checked: boolean;
};

const cents = (v: string, field: string): bigint => {
  const p = parseMoneyBR(v.trim() || "0");
  const c = p === null ? null : toCents(p);
  if (c === null) throw new ValidationError("Valor inválido. Exemplo: 1.234,56", { [field]: ["Valor inválido."] });
  return c;
};
const brl = (c: bigint) => fromCents(c).replace(".", ",");

/** Contratos do cliente (do processo, ou sem processo) e o que ainda dá para reter de cada um, sem cobrar duas vezes. */
async function contractsFor(tx: Tx | typeof db, ctx: TenantContext, clientId: string, caseId: string | null) {
  const rows = await tx.feeContract.findMany({
    where: { organizationId: ctx.organizationId, clientId, status: { in: ["ACTIVE", "TRIGGERED"] }, ...(caseId ? { OR: [{ caseId }, { caseId: null }] } : { caseId: null }) },
    orderBy: { createdAt: "desc" },
  });
  const entryIds = rows.map((r) => r.entryId).filter((x): x is string => !!x);
  const entries = entryIds.length ? await tx.financeEntry.findMany({ where: { organizationId: ctx.organizationId, id: { in: entryIds } }, select: { id: true, status: true, amount: true, paidAmount: true } }) : [];
  return rows.map((r) => {
    const e = entries.find((x) => x.id === r.entryId);
    // título cancelado (retenção estornada): o contrato volta a valer como não cobrado
    const open = r.status === "TRIGGERED" && e && e.status !== "CANCELED" ? toCents(e.amount.toString())! - toCents(e.paidAmount.toString())! : null;
    return { id: r.id, title: r.title, percent: r.percent?.toString() ?? null, fixedAmount: r.fixedAmount ? fromCents(toCents(r.fixedAmount.toString())!) : null, baseNote: r.baseNote, entryId: open === null ? null : r.entryId, open: open === null ? null : fromCents(open) };
  });
}

export async function acertoContext(ctx: TenantContext, clientId: string, caseId: string | null) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, select: { id: true, name: true } });
  if (!client) return null;
  const kase = caseId ? await db.case.findFirst({ where: { AND: [{ id: caseId, organizationId: org, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true } }) : null;
  const chart = await db.$transaction((tx) => ensureChart(tx, org));
  const [contracts, custody, openFees] = await Promise.all([
    contractsFor(db, ctx, client.id, kase?.id ?? null),
    db.journalLine.aggregate({ where: { organizationId: org, clientId: client.id, ledgerAccountId: chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)! }, _sum: { debit: true, credit: true } }),
    db.financeEntry.findMany({ where: { organizationId: org, clientId: client.id, kind: "RECEIVABLE", type: "FEE", status: { in: ["OPEN", "PARTIAL"] }, OR: [{ caseId: null }, { caseId: { notIn: await hiddenCaseIds(ctx) } }] }, orderBy: { dueDate: "asc" }, take: 10, select: { id: true, description: true, amount: true, paidAmount: true } }),
  ]);
  return {
    client,
    case: kase ? { id: kase.id, label: kase.number ? `${kase.title} (${kase.number})` : kase.title } : null,
    contracts,
    custody: fromCents((toCents(custody._sum.credit?.toString() ?? "0") ?? 0n) - (toCents(custody._sum.debit?.toString() ?? "0") ?? 0n)),
    openFees: openFees.map((f) => ({ id: f.id, description: f.description, open: fromCents(toCents(f.amount.toString())! - toCents(f.paidAmount.toString())!) })),
  };
}

export async function createAcerto(ctx: TenantContext, input: SettlementInput) {
  assertCan(ctx, "finance:write");
  const org = ctx.organizationId;
  if (!input.checked) throw new ValidationError("Confirme que conferiu a conta e a autorização para reter.", { checked: ["Marque a conferência."] });
  if (!isYmd(input.date) || input.date > todayYmd(ctx.timezone)) throw new ValidationError("Data inválida ou futura.", { date: ["Data inválida ou futura."] });
  const gross = cents(input.gross, "gross");
  const fee = cents(input.fee, "fee");
  if (gross <= 0n) throw new ValidationError("Informe o valor liberado.", { gross: ["Informe o valor liberado."] });
  const expenses = input.expenses.filter((e) => e.description.trim() || e.amount.trim()).map((e) => ({ description: e.description.trim().slice(0, 120), cents: cents(e.amount, "expenses") }));
  if (expenses.some((e) => !e.description || e.cents <= 0n)) throw new ValidationError("Cada despesa precisa de descrição e valor.", { expenses: ["Preencha descrição e valor."] });
  const { expenses: spent, net } = settlementNet(gross, fee, expenses.map((e) => e.cents));
  if (net < 0n) throw new ValidationError("Honorários e despesas passam do valor liberado.", { fee: ["A soma passa do valor liberado."] });
  if (fee + spent > 0n && !input.accountId) throw new ValidationError("Escolha a conta que recebe o que o escritório retém.", { accountId: ["Escolha a conta."] });
  const caseId = input.caseId || null;
  let paidExisting: string | null = null;

  try {
    const out = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`third:${org}:${input.clientId}`}))`;
      if (!(await tx.client.findFirst({ where: { id: input.clientId, organizationId: org, deletedAt: null }, select: { id: true } }))) throw new NotFoundError("Cliente não encontrado.");
      if (caseId && !(await tx.case.findFirst({ where: { AND: [{ id: caseId, organizationId: org, deletedAt: null, parties: { some: { clientId: input.clientId } } }, caseVisibility(ctx)] }, select: { id: true } }))) throw new ValidationError("Processo não encontrado para este cliente.", { caseId: ["Escolha um processo deste cliente."] });
      const contract = input.contractId ? (await contractsFor(tx, ctx, input.clientId, caseId)).find((c) => c.id === input.contractId) : null;
      if (input.contractId && !contract) throw new NotFoundError("Contrato não encontrado.");
      if (contract?.open !== null && contract?.open !== undefined && fee > toCents(contract.open)!) {
        throw new ValidationError(toCents(contract.open)! === 0n ? "O honorário deste contrato já foi recebido. Se for outra liberação, escolha “Sem contrato”." : `Deste contrato faltam ${formatMoneyBR(contract.open)}.`, { fee: ["Maior que o que falta receber."] });
      }

      const chart = await ensureChart(tx, org);
      if (input.alreadyReceived) {
        const sum = await tx.journalLine.aggregate({ where: { organizationId: org, clientId: input.clientId, ledgerAccountId: chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)! }, _sum: { debit: true, credit: true } });
        const held = toCents(sum._sum.credit?.toString() ?? "0")! - toCents(sum._sum.debit?.toString() ?? "0")!;
        if (held < gross) throw new ValidationError(`O escritório guarda ${formatMoneyBR(fromCents(held))} deste cliente, menos que o valor liberado.`, { gross: ["Maior que o saldo guardado."] });
      }
      const base = { clientId: input.clientId, caseId: caseId ?? "", date: input.date };
      const receiveJournalId = input.alreadyReceived ? null : (await thirdPartyReceive(ctx, { ...base, amount: brl(gross), description: "Alvará / valor liberado" }, tx)).id;
      let feeJournalId: string | null = null, feeEntryId: string | null = null, expenseJournalId: string | null = null;
      if (fee > 0n) {
        const r = await thirdPartyRetainFee(ctx, { ...base, amount: brl(fee), description: contract?.title ?? "Acerto do alvará", accountId: input.accountId! }, tx, { entryId: contract?.entryId ?? undefined });
        feeJournalId = r.id;
        feeEntryId = r.entryId;
        if (contract?.entryId) paidExisting = contract.entryId;
        else if (contract) {
          // o honorário retido É o êxito deste contrato: marcar evita gerar um segundo recebível
          await tx.feeContract.updateMany({ where: { id: contract.id, organizationId: org }, data: { status: "TRIGGERED", triggeredAt: new Date(), triggeredBase: fromCents(gross), entryId: r.entryId } });
        }
      }
      if (spent > 0n) expenseJournalId = (await thirdPartyRetainFee(ctx, { ...base, amount: brl(spent), description: expenses.map((e) => e.description).join(", ").slice(0, 180), accountId: input.accountId! }, tx, { expense: true })).id;

      const row = await tx.feeSettlement.create({
        data: {
          organizationId: org, requestKey: input.requestKey, clientId: input.clientId, caseId, contractId: contract?.id ?? null,
          contractNote: contract ? `${contract.percent ? `${percentLabel(contract.percent)} ` : ""}conforme o contrato “${contract.title}”${contract.percent && percentOfCents(gross, contract.percent) !== fee ? " (valor ajustado na conferência)" : ""}` : null,
          gross: fromCents(gross), fee: fromCents(fee), expensesTotal: fromCents(spent), expenses: expenses.map((e) => ({ description: e.description, amount: fromCents(e.cents) })), net: fromCents(net),
          receivedOn: ymdToDate(input.date), receiveJournalId, feeJournalId, feeEntryId, expenseJournalId, createdById: ctx.userId,
        },
        select: { id: true },
      });
      await audit({ action: "finance.acerto_create", organizationId: org, userId: ctx.userId, resourceType: "fee_settlement", resourceId: row.id, metadata: { clientId: input.clientId, gross: fromCents(gross), fee: fromCents(fee), expenses: fromCents(spent), net: fromCents(net) }, meta: ctx.meta }, tx);
      return row;
    }, { timeout: 20000 });
    if (paidExisting) await warnOpenCharges(org, paidExisting, ctx.userId);
    return out;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("Este acerto já foi registrado.");
    throw e;
  }
}

export type SettlementStatus = "A_REPASSAR" | "REPASSADO" | "ESTORNADO";
type Stored = { receiveJournalId: string | null; feeJournalId: string | null; expenseJournalId: string | null; transferJournalId: string | null; net: { toString(): string } };

/** A situação vem do razão: movimento estornado pela tela de terceiros desfaz o acerto (ou só o repasse). */
async function statusOf(tx: Tx | typeof db, org: string, rows: (Stored & { id: string })[]) {
  const ids = rows.flatMap((r) => [r.receiveJournalId, r.feeJournalId, r.expenseJournalId, r.transferJournalId]).filter((x): x is string => !!x);
  const reversed = new Set(ids.length ? (await tx.journalEntry.findMany({ where: { organizationId: org, reversalOfId: { in: ids } }, select: { reversalOfId: true } })).map((x) => x.reversalOfId) : []);
  return new Map(rows.map((r) => {
    const status: SettlementStatus = [r.receiveJournalId, r.feeJournalId, r.expenseJournalId].some((j) => j && reversed.has(j)) ? "ESTORNADO"
      : toCents(r.net.toString()) === 0n || (r.transferJournalId && !reversed.has(r.transferJournalId)) ? "REPASSADO" : "A_REPASSAR";
    return [r.id, status];
  }));
}

export async function registerAcertoTransfer(ctx: TenantContext, id: string, date: string) {
  assertCan(ctx, "finance:write");
  const org = ctx.organizationId;
  const hidden = await hiddenCaseIds(ctx);
  await db.$transaction(async (tx) => {
    const found = await tx.feeSettlement.findFirst({ where: { id, organizationId: org }, select: { clientId: true, caseId: true } });
    if (!found || (found.caseId && hidden.includes(found.caseId))) throw new NotFoundError("Acerto não encontrado.");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`third:${org}:${found.clientId}`}))`;
    const s = await tx.feeSettlement.findUniqueOrThrow({ where: { id } });
    const status = (await statusOf(tx, org, [s])).get(s.id);
    if (status !== "A_REPASSAR") throw new ConflictError(status === "ESTORNADO" ? "Este acerto foi estornado." : "O repasse já foi registrado.");
    if (date < dateToYmd(s.receivedOn)) throw new ValidationError("O repasse não pode ser anterior à liberação.", { date: ["Data anterior à liberação."] });
    const je = await thirdPartyTransfer(ctx, { clientId: s.clientId, caseId: s.caseId ?? "", amount: s.net.toString().replace(".", ","), date, description: "Líquido do acerto do alvará" }, tx);
    await tx.feeSettlement.update({ where: { id }, data: { transferJournalId: je.id, transferredOn: ymdToDate(date) } });
    await audit({ action: "finance.acerto_transfer", organizationId: org, userId: ctx.userId, resourceType: "fee_settlement", resourceId: id, meta: ctx.meta }, tx);
  });
}

async function officeName(org: string) {
  const o = await db.organization.findUniqueOrThrow({ where: { id: org }, select: { name: true, legalName: true, document: true } });
  return { name: o.legalName || o.name, document: o.document };
}

export async function listAcertos(ctx: TenantContext, id?: string) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const hidden = await hiddenCaseIds(ctx);
  const rows = await db.feeSettlement.findMany({ where: { organizationId: org, ...(id ? { id } : {}), OR: [{ caseId: null }, { caseId: { notIn: hidden } }] }, orderBy: { createdAt: "desc" }, take: 50 });
  const [clients, cases, status, office] = await Promise.all([
    db.client.findMany({ where: { organizationId: org, id: { in: rows.map((r) => r.clientId) } }, select: { id: true, name: true } }),
    db.case.findMany({ where: { organizationId: org, id: { in: rows.map((r) => r.caseId).filter((x): x is string => !!x) } }, select: { id: true, number: true, title: true } }),
    statusOf(db, org, rows),
    officeName(org),
  ]);
  return rows.map((r) => {
    const st = status.get(r.id)!;
    const clientName = clients.find((c) => c.id === r.clientId)?.name ?? "Cliente removido";
    const k = cases.find((c) => c.id === r.caseId);
    const v = { gross: fromCents(toCents(r.gross.toString())!), fee: fromCents(toCents(r.fee.toString())!), net: fromCents(toCents(r.net.toString())!), expenses: r.expenses as SettlementExpense[] };
    const transferredOn = st === "REPASSADO" && r.transferredOn ? dateToYmd(r.transferredOn) : null;
    return {
      id: r.id, clientName, caseLabel: k ? (k.number ?? k.title) : null, contractNote: r.contractNote, ...v, status: st,
      receivedOn: dateToYmd(r.receivedOn), transferredOn, feeEntryId: r.feeEntryId,
      message: settlementMessage({ clientName, officeName: office.name, ...v, transferredOn: transferredOn ? formatYmd(transferredOn) : null }),
    };
  });
}

/** PDF do acerto (conta em linguagem simples) ou do recibo que o cliente assina depois do repasse. */
export async function acertoPdf(ctx: TenantContext, id: string, kind: "acerto" | "recibo") {
  const [s] = await listAcertos(ctx, id);
  if (!s) throw new NotFoundError("Acerto não encontrado.");
  if (s.status === "ESTORNADO") throw new ValidationError("Este acerto foi estornado: não há documento.");
  if (kind === "recibo" && (s.status !== "REPASSADO" || toCents(s.net) === 0n)) throw new ValidationError("O recibo sai depois de registrar o repasse ao cliente.");
  const [office, letterhead] = await Promise.all([officeName(ctx.organizationId), resolveLetterhead(ctx)]);
  const head: PdfBlock[] = [{ text: `Cliente: ${s.clientName}`, bold: true }, ...(s.caseLabel ? [{ text: `Processo: ${s.caseLabel}` }] : [])];
  const account: PdfBlock = {
    columns: ["Conta", "Valor"],
    rows: [
      ["Valor liberado no processo", formatMoneyBR(s.gross)],
      ...(toCents(s.fee) ? [[`Honorários do escritório${s.contractNote ? `: ${s.contractNote}` : ""}`, `- ${formatMoneyBR(s.fee)}`]] : []),
      ...s.expenses.map((e) => [`Despesa: ${e.description}`, `- ${formatMoneyBR(e.amount)}`]),
      ["Valor que é seu", formatMoneyBR(s.net)],
    ],
  };
  const issued = { text: `Emitido em ${formatYmd(todayYmd(ctx.timezone))}.` };
  const blocks: PdfBlock[] = kind === "acerto"
    ? [...head, { text: `Valor liberado em ${formatYmd(s.receivedOn)}. Abaixo, o que fica com o escritório e o que é seu.` }, account, { text: `Valor que é seu: ${formatMoneyBR(s.net)} (${moneyInWords(s.net)}).`, bold: true }, ...(s.transferredOn ? [{ text: `Repasse registrado em ${formatYmd(s.transferredOn)}.` }] : []), issued, { signature: office.name }]
    : [...head, { text: `Recebi de ${office.name}${office.document ? ` (${office.document})` : ""} a quantia de ${formatMoneyBR(s.net)} (${moneyInWords(s.net)}), em ${formatYmd(s.transferredOn!)}, referente ao valor líquido do acerto de contas abaixo.`, size: 11 }, account, issued, { signature: s.clientName }];
  const title = kind === "acerto" ? "Acerto de contas" : "Recibo";
  const bytes = await renderLetterPdf({ title, officeName: office.name, letterhead, blocks });
  await recordExport(ctx, kind === "acerto" ? "acerto_alvara" : "recibo_acerto", 1, "pdf");
  return { bytes, name: `${kind}-${s.receivedOn}-${id.slice(0, 8)}.pdf` };
}
