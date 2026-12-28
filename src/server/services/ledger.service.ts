import { createHash, randomUUID } from "node:crypto";
import { formatDocument } from "@/lib/validation/br-documents";
import type { JournalSource, LedgerAccountType, Prisma } from "@prisma/client";
import { db, type Tx } from "@/lib/db/client";
import { dateToYmd, isYmd, todayYmd, ymdToDate, formatYmd } from "@/lib/dates/ymd";
import { addMonthsClamped, fromCents, toCents } from "@/lib/finance/money";
import { bankChildCode, centsOf, CODE, DEFAULT_CHART, expenseCodeForCategory, naturalBalance, revenueCodeFor } from "@/lib/finance/chart";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { formatMoneyBR, parseMoneyBR } from "@/lib/validation/money";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility, hiddenCaseIds } from "./case.service";
import { isUniqueViolation } from "./db-errors";

/**
 * Razão contábil (partida dobrada) do escritório.
 *
 * O gerencial (lançamentos a pagar/receber e baixas) continua sendo a fonte da verdade do dia a dia; o razão é
 * DERIVADO dele — por competência (a emissão gera receita/despesa e a baixa move o banco). `syncLedger` compara o que o
 * gerencial diz com o que o razão tem e acerta a diferença: em mês aberto troca o lançamento; em mês fechado NUNCA mexe
 * — estorna no mês corrente. Dinheiro de terceiros (clientes) é lançado direto no razão, em contas segregadas.
 */

const ONE = "ledger-sync";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const money = (v: string): bigint => {
  const m = parseMoneyBR(v);
  const c = m === null ? null : toCents(m);
  if (c === null || c <= 0n) throw new ValidationError("Informe um valor maior que zero. Exemplo: 1.234,56", { amount: ["Valor inválido. Exemplo: 1.234,56"] });
  return c;
};
const monthOf = (ymd: string) => ymd.slice(0, 7);
const lastDayOf = (month: string) => dateToYmd(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)));

// ======================= plano de contas =======================

type Chart = { byCode: Map<string, string>; bankByFinanceAccount: Map<string, string> };

/** Garante o plano padrão e uma conta contábil por conta bancária/caixa. Idempotente. */
export async function ensureChart(tx: Tx, org: string): Promise<Chart> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`chart:${org}`}))`;
  let rows = await tx.ledgerAccount.findMany({ where: { organizationId: org }, select: { id: true, code: true, financeAccountId: true, name: true } });
  const have = new Set(rows.map((r) => r.code));
  const missing = DEFAULT_CHART.filter((d) => !have.has(d.code));
  if (missing.length) {
    await tx.ledgerAccount.createMany({
      data: missing.map((d) => ({ organizationId: org, code: d.code, name: d.name, type: d.type, synthetic: d.synthetic ?? false, thirdParty: d.thirdParty ?? false, system: true })),
      skipDuplicates: true,
    });
  }
  const fin = await tx.financeAccount.findMany({ where: { organizationId: org }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
  const mapped = new Set(rows.filter((r) => r.financeAccountId).map((r) => r.financeAccountId!));
  const toCreate = fin.filter((f) => !mapped.has(f.id));
  if (toCreate.length) {
    let n = rows.filter((r) => r.code.startsWith(`${CODE.BANKS}.`)).reduce((mx, r) => Math.max(mx, Number(r.code.slice(CODE.BANKS.length + 1)) || 0), 0);
    for (const f of toCreate) {
      n += 1;
      await tx.ledgerAccount.create({ data: { organizationId: org, code: bankChildCode(n), name: f.name, type: "ASSET", system: true, financeAccountId: f.id } });
    }
  }
  // nomes das contas bancárias acompanham o cadastro
  for (const f of fin) {
    const r = rows.find((x) => x.financeAccountId === f.id);
    if (r && r.name !== f.name) await tx.ledgerAccount.update({ where: { id: r.id }, data: { name: f.name } });
  }
  if (missing.length || toCreate.length) rows = await tx.ledgerAccount.findMany({ where: { organizationId: org }, select: { id: true, code: true, financeAccountId: true, name: true } });
  return {
    byCode: new Map(rows.map((r) => [r.code, r.id])),
    bankByFinanceAccount: new Map(rows.filter((r) => r.financeAccountId).map((r) => [r.financeAccountId!, r.id])),
  };
}

export async function listLedgerAccounts(ctx: TenantContext) {
  assertCan(ctx, "finance:read");
  await db.$transaction((tx) => ensureChart(tx, ctx.organizationId));
  return db.ledgerAccount.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { code: "asc" } });
}

export async function createLedgerAccount(ctx: TenantContext, input: { code: string; name: string; type: LedgerAccountType }) {
  assertCan(ctx, "finance:manage");
  const code = input.code.trim();
  const name = input.name.trim();
  if (!/^\d+(\.\d+){0,5}$/.test(code)) throw new ValidationError("Código inválido. Exemplo: 5.1.20", { code: ["Use números separados por ponto. Exemplo: 5.1.20"] });
  if (name.length < 2 || name.length > 120) throw new ValidationError("Informe o nome da conta.", { name: ["Informe o nome da conta."] });
  const first = code.split(".")[0];
  const expect: Record<string, LedgerAccountType> = { "1": "ASSET", "2": "LIABILITY", "3": "EQUITY", "4": "REVENUE", "5": "EXPENSE" };
  if (!expect[first!]) throw new ValidationError("O código deve começar por 1 (ativo), 2 (passivo), 3 (patrimônio), 4 (receita) ou 5 (despesa).", { code: ["Comece por 1, 2, 3, 4 ou 5."] });
  if (expect[first!] !== input.type) throw new ValidationError("O tipo não combina com o código informado.", { type: ["O tipo não combina com o início do código."] });
  try {
    const a = await db.$transaction(async (tx) => {
      await ensureChart(tx, ctx.organizationId);
      const parentCode = code.includes(".") ? code.slice(0, code.lastIndexOf(".")) : null;
      if (parentCode) {
        const parent = await tx.ledgerAccount.findUnique({ where: { organizationId_code: { organizationId: ctx.organizationId, code: parentCode } } });
        if (!parent) throw new ValidationError("A conta superior não existe.", { code: [`Crie antes a conta ${parentCode}.`] });
        if (!parent.synthetic) throw new ValidationError("A conta superior recebe lançamentos e não pode ter subcontas.", { code: [`A conta ${parentCode} é analítica.`] });
      }
      return tx.ledgerAccount.create({ data: { organizationId: ctx.organizationId, code, name, type: input.type } });
    });
    await audit({ action: "ledger.account_create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "ledger_account", resourceId: a.id, meta: ctx.meta });
    return a;
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Já existe uma conta com este código.");
    throw err;
  }
}

export async function setLedgerAccountActive(ctx: TenantContext, id: string, active: boolean) {
  assertCan(ctx, "finance:manage");
  const a = await db.ledgerAccount.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!a) throw new NotFoundError("Conta não encontrada.");
  if (a.system && !active) throw new ConflictError("Contas do plano padrão não podem ser desativadas.");
  await db.ledgerAccount.update({ where: { id }, data: { active } });
  await audit({ action: active ? "ledger.account_enable" : "ledger.account_disable", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "ledger_account", resourceId: id, meta: ctx.meta });
}

/** Define em qual conta contábil uma categoria do gerencial é lançada (null = volta à sugestão pelo nome). */
export async function setCategoryLedgerAccount(ctx: TenantContext, categoryId: string, ledgerAccountId: string | null) {
  assertCan(ctx, "finance:manage");
  if (ledgerAccountId) {
    const a = await db.ledgerAccount.findFirst({ where: { id: ledgerAccountId, organizationId: ctx.organizationId, active: true, synthetic: false, thirdParty: false, type: { in: ["REVENUE", "EXPENSE"] } } });
    if (!a) throw new ValidationError("Escolha uma conta de receita ou despesa ativa.", { ledgerAccountId: ["Conta inválida."] });
  }
  const res = await db.financeCategory.updateMany({ where: { id: categoryId, organizationId: ctx.organizationId, deletedAt: null }, data: { ledgerAccountId } });
  if (res.count === 0) throw new NotFoundError("Categoria não encontrada.");
  await audit({ action: "ledger.category_map", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_category", resourceId: categoryId, metadata: { ledgerAccountId }, meta: ctx.meta });
}

// ======================= períodos =======================

async function closedMonths(tx: Tx | typeof db, org: string): Promise<Set<string>> {
  const rows = await tx.accountingPeriod.findMany({ where: { organizationId: org, status: "CLOSED" }, select: { month: true } });
  return new Set(rows.map((r) => r.month));
}

/** Bloqueia criar/alterar movimento em mês já fechado. */
export async function assertPeriodOpen(org: string, ymd: string, tx: Tx | typeof db = db) {
  const p = await tx.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month: monthOf(ymd) } }, select: { status: true } });
  if (p?.status === "CLOSED") {
    const [y, m] = monthOf(ymd).split("-");
    throw new ConflictError(`O mês ${m}/${y} está fechado. Reabra o mês (Fechamento) para lançar nele.`);
  }
}

// ======================= sincronização gerencial → razão =======================

type DLine = { accountId: string; debit: bigint; credit: bigint; clientId?: string | null; caseId?: string | null; costCenterId?: string | null; memo?: string };
type Desired = { source: JournalSource; sourceId: string; date: string; description: string; lines: DLine[] };

const fp = (d: Pick<Desired, "date" | "lines">) =>
  createHash("sha1")
    .update(JSON.stringify([d.date, d.lines.map((l) => [l.accountId, l.debit.toString(), l.credit.toString(), l.clientId ?? null, l.caseId ?? null, l.costCenterId ?? null])]))
    .digest("hex");

const lastSig = new Map<string, string>();

async function signature(org: string): Promise<string> {
  const [e, p, c, a] = await Promise.all([
    db.$queryRaw<{ n: bigint; m: Date | null }[]>`SELECT count(*) AS n, max(updated_at) AS m FROM finance_entries WHERE organization_id = ${org}::uuid`,
    db.$queryRaw<{ n: bigint; r: bigint; m: Date | null }[]>`SELECT count(*) AS n, count(reversed_at) AS r, max(created_at) AS m FROM finance_payments WHERE organization_id = ${org}::uuid`,
    db.$queryRaw<{ n: bigint; m: Date | null }[]>`SELECT count(*) AS n, max(updated_at) AS m FROM finance_categories WHERE organization_id = ${org}::uuid`,
    db.$queryRaw<{ n: bigint; m: Date | null }[]>`SELECT count(*) AS n, max(updated_at) AS m FROM finance_accounts WHERE organization_id = ${org}::uuid`,
  ]);
  const t = (d: Date | null | undefined) => d?.getTime() ?? 0;
  return [e[0]!.n, t(e[0]!.m), p[0]!.n, p[0]!.r, t(p[0]!.m), c[0]!.n, t(c[0]!.m), a[0]!.n, t(a[0]!.m)].join("|");
}

export type SyncResult = { created: number; replaced: number; reversed: number; removed: number; blocked: number; skipped: boolean };

/**
 * Faz o razão refletir o gerencial. Seguro para rodar a qualquer hora (idempotente, uma execução por vez por escritório).
 * Sem mudança no gerencial desde a última execução, não faz nada.
 */
export async function syncLedger(ctx: TenantContext, opts: { force?: boolean } = {}): Promise<SyncResult> {
  assertCan(ctx, "finance:read");
  return syncLedgerForOrg(ctx.organizationId, ctx.userId, ctx.timezone, opts);
}

export async function syncLedgerForOrg(org: string, userId: string | null, timezone: string, opts: { force?: boolean } = {}): Promise<SyncResult> {
  const sig = await signature(org);
  if (!opts.force && lastSig.get(org) === sig) return { created: 0, replaced: 0, reversed: 0, removed: 0, blocked: 0, skipped: true };
  const result = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${ONE}:${org}`}))`;
      return syncInTx(tx, org, userId, timezone);
    },
    { timeout: 300_000, maxWait: 60_000 },
  );
  lastSig.set(org, sig);
  return result;
}

async function syncInTx(tx: Tx, org: string, userId: string | null, timezone: string): Promise<SyncResult> {
  const chart = await ensureChart(tx, org);
  const acc = (code: string) => {
    const id = chart.byCode.get(code);
    if (!id) throw new Error(`Conta contábil ${code} ausente do plano.`);
    return id;
  };
  const [entries, payments, categories, finAccounts, closed, ledgerById] = await Promise.all([
    tx.financeEntry.findMany({ where: { organizationId: org }, select: { id: true, kind: true, type: true, status: true, amount: true, issueDate: true, categoryId: true, costCenterId: true, clientId: true, caseId: true, description: true } }),
    tx.financePayment.findMany({ where: { organizationId: org }, select: { id: true, entryId: true, accountId: true, amount: true, paidOn: true, reversedAt: true } }),
    tx.financeCategory.findMany({ where: { organizationId: org }, select: { id: true, name: true, ledgerAccountId: true } }),
    tx.financeAccount.findMany({ where: { organizationId: org }, select: { id: true, name: true, initialBalance: true, openingDate: true } }),
    closedMonths(tx, org),
    tx.ledgerAccount.findMany({ where: { organizationId: org }, select: { id: true, type: true, active: true } }),
  ]);
  const catById = new Map(categories.map((c) => [c.id, c]));
  const typeById = new Map(ledgerById.map((a) => [a.id, a.type]));
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const today = todayYmd(timezone);

  const resultAccount = (e: (typeof entries)[number]): string => {
    const cat = e.categoryId ? catById.get(e.categoryId) : undefined;
    if (cat?.ledgerAccountId) {
      const t = typeById.get(cat.ledgerAccountId);
      if (t === (e.kind === "RECEIVABLE" ? "REVENUE" : "EXPENSE")) return cat.ledgerAccountId;
    }
    return e.kind === "RECEIVABLE" ? acc(e.type === "EXPENSE" ? CODE.COURT_COSTS : revenueCodeFor(cat?.name, e.type)) : acc(expenseCodeForCategory(cat?.name));
  };
  const receivableAccount = (e: (typeof entries)[number]) => acc(e.kind === "RECEIVABLE" && e.type === "EXPENSE" ? CODE.REIMBURSABLE : CODE.FEES_RECEIVABLE);

  const desired = new Map<string, Desired>();
  const key = (s: JournalSource, id: string) => `${s}:${id}`;

  for (const e of entries) {
    if (e.status === "CANCELED") continue;
    const amt = centsOf(e.amount);
    if (amt <= 0n) continue;
    const dims = { clientId: e.clientId, caseId: e.caseId, costCenterId: e.costCenterId };
    const res = resultAccount(e);
    const lines: DLine[] =
      e.kind === "RECEIVABLE"
        ? [{ accountId: receivableAccount(e), debit: amt, credit: 0n, ...dims }, { accountId: res, debit: 0n, credit: amt, ...dims }]
        : [{ accountId: res, debit: amt, credit: 0n, ...dims }, { accountId: acc(CODE.PAYABLES), debit: 0n, credit: amt, ...dims }];
    desired.set(key("ENTRY", e.id), { source: "ENTRY", sourceId: e.id, date: dateToYmd(e.issueDate), description: e.description.slice(0, 200), lines });
  }
  for (const p of payments) {
    if (p.reversedAt) continue;
    const e = entryById.get(p.entryId);
    const bank = chart.bankByFinanceAccount.get(p.accountId);
    const amt = centsOf(p.amount);
    if (!e || !bank || amt <= 0n || e.status === "CANCELED") continue;
    const dims = { clientId: e.clientId, caseId: e.caseId, costCenterId: e.costCenterId };
    const lines: DLine[] =
      e.kind === "RECEIVABLE"
        ? [{ accountId: bank, debit: amt, credit: 0n, ...dims }, { accountId: receivableAccount(e), debit: 0n, credit: amt, ...dims }]
        : [{ accountId: acc(CODE.PAYABLES), debit: amt, credit: 0n, ...dims }, { accountId: bank, debit: 0n, credit: amt, ...dims }];
    desired.set(key("PAYMENT", p.id), { source: "PAYMENT", sourceId: p.id, date: dateToYmd(p.paidOn), description: `${e.kind === "RECEIVABLE" ? "Recebimento" : "Pagamento"}: ${e.description}`.slice(0, 200), lines });
  }

  // existentes (só os "ativos": sem estorno apontando para eles)
  const existingRows = await tx.journalEntry.findMany({ where: { organizationId: org, source: { in: ["ENTRY", "PAYMENT", "OPENING"] }, reversalOfId: null }, select: { id: true, source: true, sourceId: true, fingerprint: true, date: true, description: true } });
  const reversedIds = new Set((await tx.journalEntry.findMany({ where: { organizationId: org, reversalOfId: { not: null } }, select: { reversalOfId: true } })).map((r) => r.reversalOfId!));
  const active = new Map<string, typeof existingRows>();
  for (const r of existingRows) {
    if (reversedIds.has(r.id) || !r.sourceId) continue;
    const k = key(r.source, r.sourceId);
    active.set(k, [...(active.get(k) ?? []), r]);
  }

  // saldos de abertura das contas
  const openMonthStart = `${today.slice(0, 7)}-01`;
  for (const f of finAccounts) {
    const bank = chart.bankByFinanceAccount.get(f.id);
    const amt = centsOf(f.initialBalance);
    if (!bank || amt === 0n) continue;
    const prev = active.get(key("OPENING", f.id))?.[0];
    const date = f.openingDate ? dateToYmd(f.openingDate) : prev ? dateToYmd(prev.date) : openMonthStart;
    const abs = amt < 0n ? -amt : amt;
    const lines: DLine[] = amt > 0n ? [{ accountId: bank, debit: abs, credit: 0n }, { accountId: acc(CODE.OPENING_BALANCES), debit: 0n, credit: abs }] : [{ accountId: acc(CODE.OPENING_BALANCES), debit: abs, credit: 0n }, { accountId: bank, debit: 0n, credit: abs }];
    desired.set(key("OPENING", f.id), { source: "OPENING", sourceId: f.id, date, description: `Saldo de abertura: ${f.name}`, lines });
  }

  const stats: SyncResult = { created: 0, replaced: 0, reversed: 0, removed: 0, blocked: 0, skipped: false };
  const todayClosed = closed.has(monthOf(today));
  const newEntries: Prisma.JournalEntryCreateManyInput[] = [];
  const newLines: Prisma.JournalLineCreateManyInput[] = [];
  const create = (d: Desired, late: boolean, date: string) => {
    const id = randomUUID();
    newEntries.push({ id, organizationId: org, date: ymdToDate(date), description: (late ? `[após o fechamento] ${d.description}` : d.description).slice(0, 240), source: d.source, sourceId: d.sourceId, fingerprint: fp(d), late, createdById: userId });
    for (const l of d.lines) newLines.push({ organizationId: org, entryId: id, ledgerAccountId: l.accountId, debit: fromCents(l.debit), credit: fromCents(l.credit), clientId: l.clientId ?? null, caseId: l.caseId ?? null, costCenterId: l.costCenterId ?? null, memo: l.memo ?? null });
  };
  const reverse = async (j: (typeof existingRows)[number]): Promise<boolean> => {
    if (todayClosed) return false;
    const lines = await tx.journalLine.findMany({ where: { entryId: j.id } });
    const id = randomUUID();
    newEntries.push({ id, organizationId: org, date: ymdToDate(today), description: `Estorno: ${j.description}`.slice(0, 240), source: j.source, sourceId: j.sourceId, fingerprint: `reversal:${j.fingerprint}`, reversalOfId: j.id, late: true, createdById: userId });
    for (const l of lines) newLines.push({ organizationId: org, entryId: id, ledgerAccountId: l.ledgerAccountId, debit: l.credit, credit: l.debit, clientId: l.clientId, caseId: l.caseId, costCenterId: l.costCenterId, memo: l.memo });
    return true;
  };

  /**
   * Em mês fechado, mudar o nome ou o mapeamento de uma categoria não reclassifica o que já foi fechado: o lançamento
   * continua valendo se a única diferença for a conta de receita/despesa (data, valores e vínculos iguais).
   */
  const isResult = (id: string) => typeById.get(id) === "REVENUE" || typeById.get(id) === "EXPENSE";
  const onlyAccountChanged = async (j: (typeof existingRows)[number], want: Desired): Promise<boolean> => {
    const old = await tx.journalLine.findMany({ where: { entryId: j.id }, select: { ledgerAccountId: true, debit: true, credit: true } });
    const lines = want.lines.map((l) => {
      const o = old.find((x) => centsOf(x.debit) === l.debit && centsOf(x.credit) === l.credit);
      return o && o.ledgerAccountId !== l.accountId && isResult(o.ledgerAccountId) && isResult(l.accountId) ? { ...l, accountId: o.ledgerAccountId } : l;
    });
    return fp({ date: want.date, lines }) === j.fingerprint;
  };

  const keys = new Set([...desired.keys(), ...active.keys()]);
  const toDelete: string[] = [];
  for (const k of keys) {
    const want = desired.get(k);
    const have = active.get(k) ?? [];
    const wantFp = want ? fp(want) : null;
    let satisfied = false;
    for (const j of have) {
      if (want && !satisfied && j.fingerprint === wantFp) { satisfied = true; continue; }
      if (closed.has(monthOf(dateToYmd(j.date)))) {
        if (want && !satisfied && (await onlyAccountChanged(j, want))) { satisfied = true; continue; }
        if (await reverse(j)) stats.reversed += 1;
        else stats.blocked += 1;
      } else {
        toDelete.push(j.id);
        if (want) stats.replaced += 1;
        else stats.removed += 1;
      }
    }
    if (want && !satisfied) {
      const isClosed = closed.has(monthOf(want.date));
      if (isClosed && todayClosed) { stats.blocked += 1; continue; }
      create(want, isClosed, isClosed ? today : want.date);
      if (!have.length) stats.created += 1;
    }
  }
  if (toDelete.length) await tx.journalEntry.deleteMany({ where: { id: { in: toDelete }, organizationId: org } });
  for (let i = 0; i < newEntries.length; i += 1000) await tx.journalEntry.createMany({ data: newEntries.slice(i, i + 1000) });
  for (let i = 0; i < newLines.length; i += 2000) await tx.journalLine.createMany({ data: newLines.slice(i, i + 2000) });
  return stats;
}

// ======================= lançamentos manuais e dinheiro de terceiros =======================

type PostLine = { accountId: string; debit: bigint; credit: bigint; clientId?: string | null; caseId?: string | null; costCenterId?: string | null };

async function postJournal(tx: Tx, ctx: TenantContext, p: { date: string; description: string; source: JournalSource; sourceId?: string; lines: PostLine[] }) {
  const d = p.lines.reduce((a, l) => a + l.debit, 0n);
  const c = p.lines.reduce((a, l) => a + l.credit, 0n);
  if (d !== c || d === 0n) throw new ValidationError("O lançamento não fecha: débitos e créditos devem ser iguais.");
  await assertPeriodOpen(ctx.organizationId, p.date, tx);
  const d2 = { date: p.date, lines: p.lines };
  return tx.journalEntry.create({
    data: {
      organizationId: ctx.organizationId, date: ymdToDate(p.date), description: p.description.slice(0, 240), source: p.source, sourceId: p.sourceId ?? null, fingerprint: fp(d2), createdById: ctx.userId,
      lines: { create: p.lines.map((l) => ({ organizationId: ctx.organizationId, ledgerAccountId: l.accountId, debit: fromCents(l.debit), credit: fromCents(l.credit), clientId: l.clientId ?? null, caseId: l.caseId ?? null, costCenterId: l.costCenterId ?? null })) },
    },
  });
}

function assertPastOrToday(ctx: TenantContext, date: string) {
  if (!isYmd(date)) throw new ValidationError("Data inválida.", { date: ["Data inválida."] });
  if (date > todayYmd(ctx.timezone)) throw new ValidationError("A data não pode ser futura.", { date: ["A data não pode ser futura."] });
}

async function assertClient(tx: Tx, org: string, clientId: string) {
  const c = await tx.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, select: { id: true } });
  if (!c) throw new ValidationError("Cliente não encontrado.", { clientId: ["Cliente não encontrado."] });
}

/** Saldo que o escritório guarda para um cliente (valores de terceiros), em centavos. */
async function clientCustody(tx: Tx | typeof db, org: string, clientId: string, accountId: string): Promise<bigint> {
  const r = await tx.$queryRaw<{ net: string }[]>`SELECT COALESCE(SUM(credit - debit), 0)::text AS net FROM journal_lines WHERE organization_id = ${org}::uuid AND ledger_account_id = ${accountId}::uuid AND client_id = ${clientId}::uuid`;
  return centsOf(r[0]?.net);
}

/** Processo informado num movimento de terceiros: do escritório, não excluído e visível a quem lança. */
async function assertTrustCase(tx: Tx, ctx: TenantContext, caseId: string | null) {
  if (caseId && !(await tx.case.findFirst({ where: { AND: [{ id: caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true } }))) throw new ValidationError("Processo não encontrado.", { caseId: ["Processo não encontrado."] });
}

export type ThirdPartyInput = { clientId: string; caseId?: string; amount: string; date: string; description: string };

/** Entrada de dinheiro que NÃO é do escritório (alvará, depósito judicial, valor do cliente): vai para a conta de terceiros. */
export async function thirdPartyReceive(ctx: TenantContext, input: ThirdPartyInput, outer?: Tx) {
  assertCan(ctx, "finance:write");
  const amt = money(input.amount);
  assertPastOrToday(ctx, input.date);
  const desc = input.description.trim();
  if (desc.length < 3) throw new ValidationError("Descreva a origem do valor.", { description: ["Descreva a origem do valor."] });
  const run = async (tx: Tx) => {
    const chart = await ensureChart(tx, ctx.organizationId);
    await assertClient(tx, ctx.organizationId, input.clientId);
    const caseId = input.caseId || null;
    await assertTrustCase(tx, ctx, caseId);
    const je = await postJournal(tx, ctx, {
      date: input.date, description: `Valor de terceiros recebido: ${desc}`, source: "THIRD_PARTY",
      lines: [{ accountId: chart.byCode.get(CODE.THIRD_PARTY_BANK)!, debit: amt, credit: 0n, clientId: input.clientId, caseId }, { accountId: chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!, debit: 0n, credit: amt, clientId: input.clientId, caseId }],
    });
    await audit({ action: "ledger.third_party_receive", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "journal_entry", resourceId: je.id, metadata: { clientId: input.clientId, amount: fromCents(amt) }, meta: ctx.meta }, tx);
    return je.id;
  };
  return { id: outer ? await run(outer) : await db.$transaction(run) };
}

/** Repasse ao cliente: nunca passa do que o escritório guarda para ele. */
export async function thirdPartyTransfer(ctx: TenantContext, input: ThirdPartyInput, outer?: Tx) {
  assertCan(ctx, "finance:write");
  const amt = money(input.amount);
  assertPastOrToday(ctx, input.date);
  const desc = input.description.trim() || "Repasse ao cliente";
  const run = async (tx: Tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`third:${ctx.organizationId}:${input.clientId}`}))`;
    const chart = await ensureChart(tx, ctx.organizationId);
    await assertClient(tx, ctx.organizationId, input.clientId);
    await assertTrustCase(tx, ctx, input.caseId || null);
    const liability = chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!;
    const balance = await clientCustody(tx, ctx.organizationId, input.clientId, liability);
    if (amt > balance) throw new ValidationError(`Saldo insuficiente: o escritório guarda R$ ${fromCents(balance).replace(".", ",")} deste cliente.`, { amount: ["Maior que o saldo guardado para o cliente."] });
    const je = await postJournal(tx, ctx, {
      date: input.date, description: `Repasse ao cliente: ${desc}`, source: "THIRD_PARTY",
      lines: [{ accountId: liability, debit: amt, credit: 0n, clientId: input.clientId, caseId: input.caseId || null }, { accountId: chart.byCode.get(CODE.THIRD_PARTY_BANK)!, debit: 0n, credit: amt, clientId: input.clientId, caseId: input.caseId || null }],
    });
    await audit({ action: "ledger.third_party_transfer", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "journal_entry", resourceId: je.id, metadata: { clientId: input.clientId, amount: fromCents(amt) }, meta: ctx.meta }, tx);
    return je.id;
  };
  return { id: outer ? await run(outer) : await db.$transaction(run) };
}

/**
 * Honorários retidos do dinheiro do cliente: sai da conta de terceiros (razão) e entra como recebimento de honorários na conta
 * do escritório (gerencial: cria o lançamento e a baixa, que o razão contabiliza como receita).
 *
 * `opts.entryId`: o título já existe (êxito acionado) e o dinheiro retido só dá baixa nele, sem criar outro.
 * `opts.expense`: a retenção é reembolso de despesas, não honorário.
 */
export async function thirdPartyRetainFee(ctx: TenantContext, input: ThirdPartyInput & { accountId: string }, outer?: Tx, opts: { entryId?: string; expense?: boolean } = {}) {
  assertCan(ctx, "finance:write");
  const amt = money(input.amount);
  assertPastOrToday(ctx, input.date);
  const { createEntry, registerPayment } = await import("./finance.service");
  const label = opts.expense ? "Despesas" : "Honorários";
  const desc = input.description.trim() || `${label} retidos`;
  const brl = fromCents(amt).replace(".", ",");
  // tudo ou nada: se a receita ou a baixa falhar, o dinheiro continua na conta de terceiros
  const run = async (tx: Tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`third:${ctx.organizationId}:${input.clientId}`}))`;
    const chart = await ensureChart(tx, ctx.organizationId);
    await assertClient(tx, ctx.organizationId, input.clientId);
    await assertTrustCase(tx, ctx, input.caseId || null);
    const liability = chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!;
    const balance = await clientCustody(tx, ctx.organizationId, input.clientId, liability);
    if (amt > balance) throw new ValidationError(`Saldo insuficiente: o escritório guarda R$ ${fromCents(balance).replace(".", ",")} deste cliente.`, { amount: ["Maior que o saldo guardado para o cliente."] });
    if (opts.entryId && !(await tx.financeEntry.findFirst({ where: { id: opts.entryId, organizationId: ctx.organizationId, clientId: input.clientId, kind: "RECEIVABLE" }, select: { id: true } }))) throw new NotFoundError("Lançamento não encontrado.");
    const entry = opts.entryId ? { id: opts.entryId } : await createEntry(ctx, { kind: "RECEIVABLE", type: opts.expense ? "EXPENSE" : "FEE", description: `${label} retid${opts.expense ? "as" : "os"} — ${desc}`.slice(0, 200), amount: brl, issueDate: input.date, dueDate: input.date, accountId: "", categoryId: "", costCenterId: "", clientId: input.clientId, caseId: input.caseId ?? "", counterparty: "", notes: "Retido do dinheiro de terceiros do cliente.", installments: "1" }, tx);
    const paid = await registerPayment(ctx, entry.id, { amount: brl, paidOn: input.date, accountId: input.accountId, method: "Retenção", note: "Retido do dinheiro de terceiros" }, tx);
    const je = await postJournal(tx, ctx, {
      date: input.date, description: `${label} retid${opts.expense ? "as" : "os"} do valor de terceiros: ${desc}`, source: "THIRD_PARTY", sourceId: opts.entryId ? undefined : entry.id,
      lines: [{ accountId: liability, debit: amt, credit: 0n, clientId: input.clientId, caseId: input.caseId || null }, { accountId: chart.byCode.get(CODE.THIRD_PARTY_BANK)!, debit: 0n, credit: amt, clientId: input.clientId, caseId: input.caseId || null }],
    });
    await audit({ action: "ledger.third_party_retain_fee", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "journal_entry", resourceId: je.id, metadata: { clientId: input.clientId, amount: fromCents(amt), entryId: entry.id, ...(opts.entryId ? { keepEntry: true, paymentId: paid.id } : {}) }, meta: ctx.meta }, tx);
    return { id: je.id, entryId: entry.id };
  };
  return outer ? run(outer) : db.$transaction(run);
}

/**
 * Estorno de um movimento de dinheiro de terceiros (lançado errado). O original fica no histórico e um lançamento
 * inverso, datado de hoje, o anula. Numa retenção de honorários, o recebimento e o lançamento gerados também são
 * desfeitos. Exige `finance:manage` e motivo.
 */
export async function thirdPartyReverse(ctx: TenantContext, journalId: string, rawReason: string) {
  assertCan(ctx, "finance:manage");
  const reason = rawReason.trim().slice(0, 300);
  if (reason.length < 5) throw new ValidationError("Informe o motivo do estorno.", { reason: ["Informe o motivo (mínimo 5 caracteres)."] });
  const { cancelEntry, reversePayment } = await import("./finance.service");
  const org = ctx.organizationId;
  const today = todayYmd(ctx.timezone);
  try {
    return await db.$transaction(async (tx) => {
      const orig = await tx.journalEntry.findFirst({ where: { id: journalId, organizationId: org, source: "THIRD_PARTY" }, include: { lines: true } });
      if (!orig) throw new NotFoundError("Movimento não encontrado.");
      if (orig.reversalOfId) throw new ConflictError("Um estorno não pode ser estornado: registre o movimento de novo.");
      const clientId = orig.lines[0]?.clientId ?? null;
      await assertTrustCase(tx, ctx, orig.lines[0]?.caseId ?? null);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`third:${org}:${clientId}`}))`;
      if (await tx.journalEntry.findUnique({ where: { reversalOfId: orig.id }, select: { id: true } })) throw new ConflictError("Este movimento já foi estornado.");

      const chart = await ensureChart(tx, org);
      const liability = chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!;
      const custodyDelta = orig.lines.filter((l) => l.ledgerAccountId === liability).reduce((a, l) => a + centsOf(l.debit) - centsOf(l.credit), 0n);
      if (clientId && custodyDelta < 0n && (await clientCustody(tx, org, clientId, liability)) + custodyDelta < 0n) {
        throw new ConflictError("Parte deste valor já foi repassada ou retida: estorne primeiro esses movimentos.");
      }
      await assertPeriodOpen(org, today, tx);

      // retenção de honorários: desfaz também o recebimento no gerencial
      const retained = await tx.auditLog.findFirst({ where: { organizationId: org, action: "ledger.third_party_retain_fee", resourceId: orig.id }, select: { metadata: true } });
      const meta = retained?.metadata as { entryId?: string; keepEntry?: boolean; paymentId?: string } | null;
      const feeEntryId = orig.sourceId ?? meta?.entryId ?? null;
      if (meta?.keepEntry && meta.paymentId) {
        // o título já existia antes da retenção: desfaz só a baixa, o que o cliente deve continua lançado
        const p = await tx.financePayment.findFirst({ where: { id: meta.paymentId, organizationId: org, reversedAt: null }, select: { id: true } });
        if (p) await reversePayment(ctx, p.id, reason, tx);
      } else if (feeEntryId) {
        const entry = await tx.financeEntry.findFirst({ where: { id: feeEntryId, organizationId: org }, select: { status: true, payments: { where: { reversedAt: null }, select: { id: true } } } });
        if (entry) {
          for (const p of entry.payments) await reversePayment(ctx, p.id, reason, tx);
          if (entry.status !== "CANCELED") await cancelEntry(ctx, feeEntryId, reason, tx);
        }
      }

      const je = await tx.journalEntry.create({
        data: {
          organizationId: org, date: ymdToDate(today), description: `Estorno: ${orig.description} (${reason})`.slice(0, 240), source: "THIRD_PARTY", sourceId: orig.sourceId,
          fingerprint: `reversal:${orig.fingerprint}`, reversalOfId: orig.id, createdById: ctx.userId,
          lines: { create: orig.lines.map((l) => ({ organizationId: org, ledgerAccountId: l.ledgerAccountId, debit: l.credit, credit: l.debit, clientId: l.clientId, caseId: l.caseId, costCenterId: l.costCenterId, memo: l.memo })) },
        },
        select: { id: true },
      });
      await audit({ action: "ledger.third_party_reverse", organizationId: org, userId: ctx.userId, resourceType: "journal_entry", resourceId: je.id, metadata: { reversedId: orig.id, clientId, entryId: feeEntryId, reason }, meta: ctx.meta }, tx);
      return { id: je.id };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Este movimento já foi estornado.");
    throw err;
  }
}

// ======================= sigilo =======================

const SECRET_TEXT = "Lançamento de processo sigiloso";

/**
 * O que identifica um processo sigiloso nas telas e arquivos contábeis, para quem não tem acesso: o processo nas linhas
 * do razão e os títulos/baixas ligados a ele. Os valores continuam (o razão precisa fechar); texto e cliente, não.
 */
async function secretFilter(ctx: TenantContext) {
  const hidden = await hiddenCaseIds(ctx);
  const entries = hidden.length
    ? await db.financeEntry.findMany({ where: { organizationId: ctx.organizationId, caseId: { in: hidden } }, select: { id: true, payments: { select: { id: true } } } })
    : [];
  const cases = new Set(hidden);
  const sources = new Set(entries.flatMap((e) => [e.id, ...e.payments.map((p) => p.id)]));
  return {
    entry: (id: string) => sources.has(id),
    line: (caseId: string | null, sourceId: string | null) => (!!caseId && cases.has(caseId)) || (!!sourceId && sources.has(sourceId)),
  };
}

export async function thirdPartyOverview(ctx: TenantContext) {
  assertCan(ctx, "finance:read");
  const chart = await db.$transaction((tx) => ensureChart(tx, ctx.organizationId));
  const liability = chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!;
  const bank = chart.byCode.get(CODE.THIRD_PARTY_BANK)!;
  const rows = await db.$queryRaw<{ client_id: string | null; net: string; last: Date | null }[]>`
    SELECT l.client_id::text AS client_id, SUM(l.credit - l.debit)::text AS net, max(j.date) AS last
    FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
    WHERE l.organization_id = ${ctx.organizationId}::uuid AND l.ledger_account_id = ${liability}::uuid GROUP BY 1`;
  const bankNet = await db.$queryRaw<{ net: string }[]>`SELECT COALESCE(SUM(debit - credit), 0)::text AS net FROM journal_lines WHERE organization_id = ${ctx.organizationId}::uuid AND ledger_account_id = ${bank}::uuid`;
  const ids = rows.map((r) => r.client_id).filter((x): x is string => !!x);
  const clients = ids.length ? await db.client.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId }, select: { id: true, name: true } }) : [];
  const names = new Map(clients.map((c) => [c.id, c.name]));
  const list = rows
    .map((r) => ({ clientId: r.client_id, name: r.client_id ? (names.get(r.client_id) ?? "Cliente removido") : "Sem cliente", balance: centsOf(r.net), last: r.last ? dateToYmd(r.last) : null }))
    .filter((r) => r.balance !== 0n)
    .sort((a, b) => (a.balance < b.balance ? 1 : -1));
  const total = list.reduce((a, r) => a + r.balance, 0n);
  const bankBalance = centsOf(bankNet[0]?.net);
  const recent = await db.journalEntry.findMany({ where: { organizationId: ctx.organizationId, source: "THIRD_PARTY" }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 30, include: { lines: { select: { clientId: true, caseId: true, debit: true, credit: true, ledgerAccountId: true } } } });
  const secret = await secretFilter(ctx);
  const reversed = new Set((await db.journalEntry.findMany({ where: { organizationId: ctx.organizationId, reversalOfId: { in: recent.map((j) => j.id) } }, select: { reversalOfId: true } })).map((r) => r.reversalOfId));
  return {
    clients: list.map((r) => ({ clientId: r.clientId, name: r.name, balance: fromCents(r.balance), last: r.last })),
    total: fromCents(total),
    custodyBank: fromCents(bankBalance),
    consistent: bankBalance === total,
    recent: recent.map((j) => {
      const hidden = j.lines.some((l) => secret.line(l.caseId, j.sourceId));
      return { id: j.id, date: dateToYmd(j.date), description: hidden ? SECRET_TEXT : j.description, amount: j.lines.filter((l) => l.ledgerAccountId === liability).reduce((a, l) => a + centsOf(l.credit) - centsOf(l.debit), 0n).toString(), clientId: hidden ? null : (j.lines[0]?.clientId ?? null), reversible: !hidden && !j.reversalOfId && !reversed.has(j.id), reversed: reversed.has(j.id) };
    }),
  };
}

/**
 * Extrato do dinheiro de um cliente para prestar contas: saldo anterior, entradas, saídas e saldo no período.
 * Processo sigiloso, para quem não tem acesso, aparece sem o texto (o valor continua, o saldo precisa fechar).
 */
export async function thirdPartyStatement(ctx: TenantContext, clientId: string, f: { from?: string | null; to?: string | null } = {}) {
  assertCan(ctx, "finance:read");
  const from = f.from && isYmd(f.from) ? f.from : null;
  const to = f.to && isYmd(f.to) ? f.to : todayYmd(ctx.timezone);
  if (from && from > to) throw new ValidationError("Período inválido.");
  const client = await db.client.findFirst({ where: { id: clientId, organizationId: ctx.organizationId }, select: { name: true } });
  if (!client) throw new NotFoundError("Cliente não encontrado.");
  const chart = await db.$transaction((tx) => ensureChart(tx, ctx.organizationId));
  const liability = chart.byCode.get(CODE.THIRD_PARTY_LIABILITY)!;
  const rows = await db.journalLine.findMany({
    where: { organizationId: ctx.organizationId, ledgerAccountId: liability, clientId, entry: { date: { lte: ymdToDate(to) } } },
    orderBy: [{ entry: { date: "asc" } }, { entry: { createdAt: "asc" } }],
    select: { debit: true, credit: true, caseId: true, entry: { select: { date: true, description: true, sourceId: true } } },
  });
  const secret = await secretFilter(ctx);
  let opening = 0n, balance = 0n, inflow = 0n, outflow = 0n;
  const lines: { date: string; description: string; inflow: string; outflow: string; balance: string }[] = [];
  for (const r of rows) {
    const credit = centsOf(r.credit.toString()), debit = centsOf(r.debit.toString());
    balance += credit - debit;
    const date = dateToYmd(r.entry.date);
    if (from && date < from) { opening = balance; continue; }
    inflow += credit;
    outflow += debit;
    lines.push({ date, description: secret.line(r.caseId, r.entry.sourceId) ? SECRET_TEXT : r.entry.description, inflow: fromCents(credit), outflow: fromCents(debit), balance: fromCents(balance) });
  }
  return { clientName: client.name, from, to, opening: fromCents(opening), inflow: fromCents(inflow), outflow: fromCents(outflow), balance: fromCents(balance), lines };
}

// ======================= relatórios =======================

type TbRow = { id: string; code: string; name: string; type: LedgerAccountType; synthetic: boolean; thirdParty: boolean; level: number; opening: bigint; debit: bigint; credit: bigint; closing: bigint };

function rangeOf(from: string, to: string) {
  if (!isYmd(from) || !isYmd(to) || from > to) throw new ValidationError("Período inválido.");
  return { from, to };
}

/** Balancete: saldo anterior, movimento (débito/crédito) e saldo final de cada conta no período. Contas sintéticas somam as filhas. */
export async function trialBalance(ctx: TenantContext, f: { from: string; to: string }) {
  assertCan(ctx, "finance:read");
  const { from, to } = rangeOf(f.from, f.to);
  await syncLedger(ctx);
  const rows = await db.$queryRaw<{ id: string; code: string; name: string; type: LedgerAccountType; synthetic: boolean; third_party: boolean; opening: string; debit: string; credit: string }[]>`
    SELECT a.id::text AS id, a.code, a.name, a.type::text AS type, a.synthetic, a.third_party,
      COALESCE(SUM(CASE WHEN j.date < ${from}::date THEN l.debit - l.credit END), 0)::text AS opening,
      COALESCE(SUM(CASE WHEN j.date >= ${from}::date AND j.date <= ${to}::date THEN l.debit END), 0)::text AS debit,
      COALESCE(SUM(CASE WHEN j.date >= ${from}::date AND j.date <= ${to}::date THEN l.credit END), 0)::text AS credit
    FROM ledger_accounts a
    LEFT JOIN journal_lines l ON l.ledger_account_id = a.id
    LEFT JOIN journal_entries j ON j.id = l.entry_id
    WHERE a.organization_id = ${ctx.organizationId}::uuid
    GROUP BY a.id ORDER BY a.code`;
  const base: TbRow[] = rows.map((r) => {
    const opening = centsOf(r.opening);
    const debit = centsOf(r.debit);
    const credit = centsOf(r.credit);
    return { id: r.id, code: r.code, name: r.name, type: r.type, synthetic: r.synthetic, thirdParty: r.third_party, level: r.code.split(".").length, opening, debit, credit, closing: opening + debit - credit };
  });
  for (const s of base.filter((r) => r.synthetic)) {
    const kids = base.filter((k) => !k.synthetic && k.code.startsWith(`${s.code}.`));
    s.opening = kids.reduce((a, k) => a + k.opening, 0n);
    s.debit = kids.reduce((a, k) => a + k.debit, 0n);
    s.credit = kids.reduce((a, k) => a + k.credit, 0n);
    s.closing = kids.reduce((a, k) => a + k.closing, 0n);
  }
  const leaves = base.filter((r) => !r.synthetic);
  const totalDebit = leaves.reduce((a, r) => a + r.debit, 0n);
  const totalCredit = leaves.reduce((a, r) => a + r.credit, 0n);
  const openingNet = leaves.reduce((a, r) => a + r.opening, 0n);
  const visible = base.filter((r) => r.synthetic ? r.debit !== 0n || r.credit !== 0n || r.opening !== 0n : r.debit !== 0n || r.credit !== 0n || r.opening !== 0n);
  const fmt = (r: TbRow) => ({ id: r.id, code: r.code, name: r.name, type: r.type, synthetic: r.synthetic, thirdParty: r.thirdParty, level: r.level, opening: fromCents(r.opening), debit: fromCents(r.debit), credit: fromCents(r.credit), closing: fromCents(r.closing) });
  return { from, to, rows: visible.map(fmt), totalDebit: fromCents(totalDebit), totalCredit: fromCents(totalCredit), balanced: totalDebit - totalCredit === 0n && openingNet === 0n };
}

export type IncomeLine = { code: string; name: string; type: "REVENUE" | "EXPENSE"; total: string; months: Record<string, string> };

/** DRE por competência (regime de competência): receitas − despesas do escritório. Dinheiro de terceiros nunca entra. */
export async function incomeStatement(ctx: TenantContext, f: { from: string; to: string }) {
  assertCan(ctx, "finance:read");
  const { from, to } = rangeOf(f.from, f.to);
  await syncLedger(ctx);
  const rows = await db.$queryRaw<{ code: string; name: string; type: string; m: string; net: string }[]>`
    SELECT a.code, a.name, a.type::text AS type, to_char(j.date, 'YYYY-MM') AS m,
      SUM(CASE WHEN a.type = 'REVENUE' THEN l.credit - l.debit ELSE l.debit - l.credit END)::text AS net
    FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id JOIN ledger_accounts a ON a.id = l.ledger_account_id
    WHERE l.organization_id = ${ctx.organizationId}::uuid AND a.type IN ('REVENUE', 'EXPENSE') AND a.third_party = false AND j.date >= ${from}::date AND j.date <= ${to}::date
    GROUP BY a.code, a.name, a.type, 4 ORDER BY a.code`;
  const months: string[] = [];
  for (let m = monthOf(from); m <= monthOf(to); m = addMonthsClamped(`${m}-01`, 1).slice(0, 7)) months.push(m);
  const map = new Map<string, { code: string; name: string; type: "REVENUE" | "EXPENSE"; total: bigint; months: Record<string, bigint> }>();
  for (const r of rows) {
    const cur = map.get(r.code) ?? { code: r.code, name: r.name, type: r.type as "REVENUE" | "EXPENSE", total: 0n, months: {} };
    const v = centsOf(r.net);
    cur.total += v;
    cur.months[r.m] = (cur.months[r.m] ?? 0n) + v;
    map.set(r.code, cur);
  }
  const lines = [...map.values()];
  const fmt = (l: (typeof lines)[number]): IncomeLine => ({ code: l.code, name: l.name, type: l.type, total: fromCents(l.total), months: Object.fromEntries(months.map((m) => [m, fromCents(l.months[m] ?? 0n)])) });
  const revenue = lines.filter((l) => l.type === "REVENUE");
  const expense = lines.filter((l) => l.type === "EXPENSE");
  const sum = (ls: typeof lines, m?: string) => ls.reduce((a, l) => a + (m ? (l.months[m] ?? 0n) : l.total), 0n);
  const totalRevenue = sum(revenue);
  const totalExpense = sum(expense);
  return {
    from, to, months,
    revenue: revenue.map(fmt), expense: expense.map(fmt),
    totalRevenue: fromCents(totalRevenue), totalExpense: fromCents(totalExpense), result: fromCents(totalRevenue - totalExpense),
    margin: totalRevenue > 0n ? Number(((totalRevenue - totalExpense) * 10000n) / totalRevenue) / 100 : null,
    byMonth: months.map((m) => ({ month: m, revenue: fromCents(sum(revenue, m)), expense: fromCents(sum(expense, m)), result: fromCents(sum(revenue, m) - sum(expense, m)) })),
  };
}

/** Quanto da receita por competência realmente entrou no período, e quanto é de parcela que só vence depois dele. */
export async function incomeCashCheck(ctx: TenantContext, f: { from: string; to: string }) {
  assertCan(ctx, "finance:read");
  const { from, to } = rangeOf(f.from, f.to);
  const receivable = { kind: "RECEIVABLE" as const, type: { not: "EXPENSE" as const }, status: { not: "CANCELED" as const } };
  const period = { gte: ymdToDate(from), lte: ymdToDate(to) };
  const [received, later] = await Promise.all([
    db.financePayment.aggregate({ where: { organizationId: ctx.organizationId, reversedAt: null, paidOn: period, entry: receivable }, _sum: { amount: true } }),
    db.financeEntry.aggregate({ where: { organizationId: ctx.organizationId, ...receivable, issueDate: period, dueDate: { gt: ymdToDate(to) } }, _sum: { amount: true } }),
  ]);
  return { received: fromCents(centsOf(received._sum.amount)), dueLater: fromCents(centsOf(later._sum.amount)) };
}

/** Balanço patrimonial em uma data. O resultado ainda não encerrado entra como "resultado acumulado". */
export async function balanceSheet(ctx: TenantContext, asOf: string) {
  assertCan(ctx, "finance:read");
  if (!isYmd(asOf)) throw new ValidationError("Data inválida.");
  await syncLedger(ctx);
  const rows = await db.$queryRaw<{ code: string; name: string; type: LedgerAccountType; third_party: boolean; debit: string; credit: string }[]>`
    SELECT a.code, a.name, a.type::text AS type, a.third_party, COALESCE(SUM(l.debit), 0)::text AS debit, COALESCE(SUM(l.credit), 0)::text AS credit
    FROM ledger_accounts a LEFT JOIN journal_lines l ON l.ledger_account_id = a.id LEFT JOIN journal_entries j ON j.id = l.entry_id AND j.date <= ${asOf}::date
    WHERE a.organization_id = ${ctx.organizationId}::uuid AND a.synthetic = false AND (l.id IS NULL OR j.id IS NOT NULL)
    GROUP BY a.code, a.name, a.type, a.third_party ORDER BY a.code`;
  const bal = (r: (typeof rows)[number]) => naturalBalance(r.type, centsOf(r.debit), centsOf(r.credit));
  const pick = (t: LedgerAccountType) => rows.filter((r) => r.type === t).map((r) => ({ code: r.code, name: r.name, thirdParty: r.third_party, balance: bal(r) })).filter((r) => r.balance !== 0n);
  const assets = pick("ASSET");
  const liabilities = pick("LIABILITY");
  const equity = pick("EQUITY");
  const revenue = rows.filter((r) => r.type === "REVENUE" && !r.third_party).reduce((a, r) => a + bal(r), 0n);
  const expense = rows.filter((r) => r.type === "EXPENSE" && !r.third_party).reduce((a, r) => a + bal(r), 0n);
  const result = revenue - expense;
  const sum = (l: { balance: bigint }[]) => l.reduce((a, r) => a + r.balance, 0n);
  const f = (l: { code: string; name: string; thirdParty: boolean; balance: bigint }[]) => l.map((r) => ({ code: r.code, name: r.name, thirdParty: r.thirdParty, balance: fromCents(r.balance) }));
  return {
    asOf, assets: f(assets), liabilities: f(liabilities), equity: f(equity), accumulatedResult: fromCents(result),
    totalAssets: fromCents(sum(assets)), totalLiabilities: fromCents(sum(liabilities)), totalEquity: fromCents(sum(equity) + result),
    balanced: sum(assets) === sum(liabilities) + sum(equity) + result,
  };
}

/** Razão de uma conta: cada movimento com o saldo corrido. */
export async function ledgerStatement(ctx: TenantContext, accountId: string, f: { from: string; to: string }) {
  assertCan(ctx, "finance:read");
  const { from, to } = rangeOf(f.from, f.to);
  await syncLedger(ctx);
  const a = await db.ledgerAccount.findFirst({ where: { id: accountId, organizationId: ctx.organizationId } });
  if (!a) throw new NotFoundError("Conta não encontrada.");
  const opening = await db.$queryRaw<{ net: string }[]>`SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS net FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id WHERE l.organization_id = ${ctx.organizationId}::uuid AND l.ledger_account_id = ${accountId}::uuid AND j.date < ${from}::date`;
  const secret = await secretFilter(ctx);
  const lines = await db.$queryRaw<{ id: string; date: Date; description: string; debit: string; credit: string; case_id: string | null; source_id: string | null }[]>`
    SELECT l.id::text AS id, j.date, j.description, l.debit::text AS debit, l.credit::text AS credit, l.case_id::text AS case_id, j.source_id
    FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id
    WHERE l.organization_id = ${ctx.organizationId}::uuid AND l.ledger_account_id = ${accountId}::uuid AND j.date >= ${from}::date AND j.date <= ${to}::date
    ORDER BY j.date, j.created_at, l.id LIMIT 2000`;
  let run = naturalBalance(a.type, centsOf(opening[0]?.net) > 0n ? centsOf(opening[0]?.net) : 0n, centsOf(opening[0]?.net) < 0n ? -centsOf(opening[0]?.net) : 0n);
  const openingBalance = run;
  const out = lines.map((l) => {
    run += naturalBalance(a.type, centsOf(l.debit), centsOf(l.credit));
    return { id: l.id, date: dateToYmd(l.date), description: secret.line(l.case_id, l.source_id) ? SECRET_TEXT : l.description, debit: l.debit, credit: l.credit, balance: fromCents(run) };
  });
  return { account: { id: a.id, code: a.code, name: a.name, type: a.type }, from, to, opening: fromCents(openingBalance), lines: out, closing: fromCents(run), truncated: lines.length >= 2000 };
}

/** Rentabilidade: receita − despesa ligadas a cada cliente (ou centro de custo) no período, por competência. */
export async function profitability(ctx: TenantContext, f: { from: string; to: string; by: "client" | "costCenter" }) {
  assertCan(ctx, "finance:read");
  const { from, to } = rangeOf(f.from, f.to);
  await syncLedger(ctx);
  // lançamento com processo e sem cliente conta para o cliente do processo
  const col = f.by === "client"
    ? "COALESCE(l.client_id, (SELECT cp.client_id FROM case_parties cp WHERE cp.case_id = l.case_id AND cp.organization_id = l.organization_id AND cp.is_our_client AND cp.client_id IS NOT NULL ORDER BY cp.created_at, cp.id LIMIT 1))"
    : "l.cost_center_id";
  const rows = await db.$queryRawUnsafe<{ k: string | null; revenue: string; expense: string }[]>(
    `SELECT (${col})::text AS k,
       COALESCE(SUM(CASE WHEN a.type = 'REVENUE' THEN l.credit - l.debit END), 0)::text AS revenue,
       COALESCE(SUM(CASE WHEN a.type = 'EXPENSE' THEN l.debit - l.credit END), 0)::text AS expense
     FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id JOIN ledger_accounts a ON a.id = l.ledger_account_id
     WHERE l.organization_id = $1::uuid AND a.type IN ('REVENUE', 'EXPENSE') AND a.third_party = false AND j.date >= $2::date AND j.date <= $3::date
     GROUP BY 1`,
    ctx.organizationId, from, to,
  );
  const ids = rows.map((r) => r.k).filter((x): x is string => !!x);
  const names = new Map<string, string>();
  if (ids.length) {
    const list = f.by === "client"
      ? await db.client.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId }, select: { id: true, name: true } })
      : await db.costCenter.findMany({ where: { id: { in: ids }, organizationId: ctx.organizationId }, select: { id: true, name: true } });
    for (const c of list) names.set(c.id, c.name);
  }
  return rows
    .map((r) => {
      const rev = centsOf(r.revenue);
      const exp = centsOf(r.expense);
      return { id: r.k, name: r.k ? (names.get(r.k) ?? "Removido") : f.by === "client" ? "Sem cliente (despesas gerais)" : "Sem centro de custo", revenue: fromCents(rev), expense: fromCents(exp), result: fromCents(rev - exp), margin: rev > 0n ? Number(((rev - exp) * 10000n) / rev) / 100 : null, _rev: rev };
    })
    .sort((a, b) => (a._rev < b._rev ? 1 : -1))
    .map(({ _rev, ...r }) => (void _rev, r));
}

// ======================= fechamento de período =======================

export type CloseCheck = { key: string; label: string; ok: boolean; blocker: boolean; count: number; detail: string; href?: string };

export async function periodChecklist(ctx: TenantContext, month: string) {
  assertCan(ctx, "finance:read");
  if (!MONTH.test(month)) throw new ValidationError("Mês inválido. Use AAAA-MM.");
  const org = ctx.organizationId;
  const from = `${month}-01`;
  const to = lastDayOf(month);
  const sync = await syncLedger(ctx);
  const [statementLines, movements, pendingLines, noCategory, feePaidNoNfse, pendingReview, noLink, tb, period, current] = await Promise.all([
    db.bankStatementLine.count({ where: { organizationId: org, postedOn: { gte: ymdToDate(from), lte: ymdToDate(to) } } }),
    db.journalEntry.count({ where: { organizationId: org, date: { gte: ymdToDate(from), lte: ymdToDate(to) } } }),
    db.bankStatementLine.count({ where: { organizationId: org, status: "PENDING", postedOn: { gte: ymdToDate(from), lte: ymdToDate(to) } } }),
    db.financeEntry.count({ where: { organizationId: org, status: { not: "CANCELED" }, categoryId: null, issueDate: { gte: ymdToDate(from), lte: ymdToDate(to) } } }),
    db.$queryRaw<{ n: bigint }[]>`SELECT count(DISTINCT e.id) AS n FROM finance_entries e JOIN finance_payments p ON p.entry_id = e.id AND p.reversed_at IS NULL WHERE e.organization_id = ${org}::uuid AND e.kind = 'RECEIVABLE' AND e.type = 'FEE' AND e.nfse_number IS NULL AND e.status <> 'CANCELED' AND p.paid_on >= ${from}::date AND p.paid_on <= ${to}::date`,
    db.reviewItem.count({ where: { organizationId: org, status: "PENDING", kind: { in: ["CLASSIFY_STATEMENT_LINE", "DUPLICATE_SUSPECT"] } } }),
    db.financeEntry.count({ where: { organizationId: org, status: { not: "CANCELED" }, kind: "RECEIVABLE", type: "FEE", clientId: null, issueDate: { gte: ymdToDate(from), lte: ymdToDate(to) } } }),
    trialBalance(ctx, { from, to }),
    db.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month } } }),
    Promise.resolve(todayYmd(ctx.timezone).slice(0, 7)),
  ]);
  const prev = addMonthsClamped(`${month}-01`, -1).slice(0, 7);
  const prevPeriod = await db.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month: prev } } });
  const hasEarlier = (await db.journalEntry.count({ where: { organizationId: org, date: { lt: ymdToDate(from) } } })) > 0;
  const checks: CloseCheck[] = [
    { key: "past", label: "O mês já terminou", ok: month < current, blocker: true, count: month < current ? 0 : 1, detail: month < current ? "Mês encerrado." : "Só se fecha um mês depois do último dia dele." },
    { key: "previous", label: "Mês anterior fechado", ok: !hasEarlier || prevPeriod?.status === "CLOSED", blocker: false, count: !hasEarlier || prevPeriod?.status === "CLOSED" ? 0 : 1, detail: "Fechar em ordem evita diferenças de saldo entre os meses." },
    { key: "balanced", label: "Débitos = créditos (balancete fecha)", ok: tb.balanced, blocker: true, count: tb.balanced ? 0 : 1, detail: tb.balanced ? `Débitos e créditos de ${formatMoneyBR(tb.totalDebit)}.` : "O razão está desbalanceado. Fale com o suporte." },
    statementLines === 0
      ? { key: "bank", label: "Nenhum extrato importado", ok: false, blocker: false, count: 0, detail: "Nenhum extrato importado neste mês: o banco não foi conferido.", href: "/financeiro/conciliacao" }
      : { key: "bank", label: "Extrato conciliado", ok: pendingLines === 0, blocker: true, count: pendingLines, detail: pendingLines ? `${pendingLines} linha(s) do extrato ainda sem conciliação neste mês.` : "Todas as linhas do extrato foram tratadas.", href: "/financeiro/conciliacao" },
    { key: "review", label: "Fila do assistente sem pendências de classificação", ok: pendingReview === 0, blocker: true, count: pendingReview, detail: pendingReview ? `${pendingReview} item(ns) aguardando a sua decisão.` : "Nada pendente.", href: "/financeiro/assistente" },
    { key: "category", label: "Lançamentos com categoria", ok: noCategory === 0, blocker: false, count: noCategory, detail: noCategory ? `${noCategory} lançamento(s) sem categoria vão para "Outras despesas/receitas".` : "Tudo categorizado.", href: "/financeiro/lancamentos" },
    { key: "client", label: "Honorários com cliente identificado", ok: noLink === 0, blocker: false, count: noLink, detail: noLink ? `${noLink} honorário(s) sem cliente: a rentabilidade por cliente fica incompleta.` : "Tudo vinculado.", href: "/financeiro/lancamentos" },
    { key: "nfse", label: "NFS-e dos honorários recebidos", ok: Number(feePaidNoNfse[0]?.n ?? 0) === 0, blocker: false, count: Number(feePaidNoNfse[0]?.n ?? 0), detail: Number(feePaidNoNfse[0]?.n ?? 0) ? `${Number(feePaidNoNfse[0]!.n)} recebimento(s) de honorários sem número de nota informado.` : "Todas as notas informadas.", href: "/financeiro/assistente" },
  ];
  return { month, status: period?.status ?? "OPEN", closedAt: period?.closedAt?.toISOString() ?? null, checks, canClose: checks.filter((c) => c.blocker).every((c) => c.ok) && (period?.status ?? "OPEN") === "OPEN", noMovement: movements === 0, sync };
}

export async function listPeriods(ctx: TenantContext) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const [periods, months] = await Promise.all([
    db.accountingPeriod.findMany({ where: { organizationId: org } }),
    db.$queryRaw<{ m: string }[]>`SELECT DISTINCT to_char(date, 'YYYY-MM') AS m FROM journal_entries WHERE organization_id = ${org}::uuid`,
  ]);
  const today = todayYmd(ctx.timezone).slice(0, 7);
  const set = new Set<string>([today, ...months.map((m) => m.m), ...periods.map((p) => p.month)]);
  const byMonth = new Map(periods.map((p) => [p.month, p]));
  return [...set].sort().reverse().map((m) => ({ month: m, status: byMonth.get(m)?.status ?? "OPEN", closedAt: byMonth.get(m)?.closedAt?.toISOString() ?? null, current: m === today, snapshot: (byMonth.get(m)?.snapshot ?? null) as null | Record<string, string> }));
}

/** Fecha o mês: confere os bloqueios, grava os totais e trava os lançamentos (também no banco). */
export async function closePeriod(ctx: TenantContext, month: string) {
  assertCan(ctx, "finance:manage");
  const list = await periodChecklist(ctx, month);
  if (list.status === "CLOSED") throw new ConflictError("Este mês já está fechado.");
  const blockers = list.checks.filter((c) => c.blocker && !c.ok);
  if (blockers.length) throw new ConflictError(`Não dá para fechar: ${blockers.map((b) => b.label.toLowerCase()).join("; ")}.`);
  const from = `${month}-01`;
  const to = lastDayOf(month);
  const [tb, dre] = await Promise.all([trialBalance(ctx, { from, to }), incomeStatement(ctx, { from, to })]);
  const snapshot = { debit: tb.totalDebit, credit: tb.totalCredit, revenue: dre.totalRevenue, expense: dre.totalExpense, result: dre.result };
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${ONE}:${ctx.organizationId}`}))`;
    await tx.accountingPeriod.upsert({
      where: { organizationId_month: { organizationId: ctx.organizationId, month } },
      create: { organizationId: ctx.organizationId, month, status: "CLOSED", closedAt: new Date(), closedById: ctx.userId, snapshot },
      update: { status: "CLOSED", closedAt: new Date(), closedById: ctx.userId, snapshot, reopenReason: null },
    });
    await audit({ action: "ledger.period_close", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "accounting_period", resourceId: month, metadata: snapshot, meta: ctx.meta }, tx);
  });
  return { month, snapshot };
}

/** Reabre um mês (só o mais recente dos fechados, com motivo). Tudo fica na trilha de auditoria. */
export async function reopenPeriod(ctx: TenantContext, month: string, reason: string) {
  assertCan(ctx, "finance:manage");
  if (!MONTH.test(month)) throw new ValidationError("Mês inválido.");
  const why = reason.trim();
  if (why.length < 5) throw new ValidationError("Informe o motivo da reabertura.", { reason: ["Informe o motivo (mínimo 5 caracteres)."] });
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${ONE}:${ctx.organizationId}`}))`;
    const later = await tx.accountingPeriod.findFirst({ where: { organizationId: ctx.organizationId, status: "CLOSED", month: { gt: month } }, select: { month: true } });
    if (later) throw new ConflictError(`Reabra primeiro ${later.month.slice(5)}/${later.month.slice(0, 4)}: os meses são reabertos do mais recente para o mais antigo.`);
    const res = await tx.accountingPeriod.updateMany({ where: { organizationId: ctx.organizationId, month, status: "CLOSED" }, data: { status: "OPEN", reopenedAt: new Date(), reopenedById: ctx.userId, reopenReason: why } });
    if (res.count === 0) throw new ConflictError("Este mês não está fechado.");
    await audit({ action: "ledger.period_reopen", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "accounting_period", resourceId: month, metadata: { reason: why }, meta: ctx.meta }, tx);
  });
  lastSig.delete(ctx.organizationId);
}

// ======================= pacote do contador =======================

const csv = (rows: (string | number | null)[][]) =>
  `\uFEFF${rows.map((r) => r.map((c) => { const s = c === null ? "" : String(c); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(";")).join("\r\n")}\r\n`;
const br = (v: string) => {
  const [int = "0", frac = ""] = v.split(".");
  return `${int},${frac.padEnd(2, "0")}`; // sempre duas casas
};

/** Arquivos CSV (diário, balancete, DRE e títulos em aberto) do mês, prontos para o contador. */
export async function accountantPackage(ctx: TenantContext, month: string) {
  assertCan(ctx, "finance:read");
  if (!MONTH.test(month)) throw new ValidationError("Mês inválido. Use AAAA-MM.");
  const from = `${month}-01`;
  const to = lastDayOf(month);
  await syncLedger(ctx);
  const org = ctx.organizationId;
  const secret = await secretFilter(ctx);
  const [tb, dre, journal, open, period] = await Promise.all([
    trialBalance(ctx, { from, to }),
    incomeStatement(ctx, { from, to }),
    db.$queryRaw<{ date: Date; id: string; description: string; code: string; name: string; debit: string; credit: string; client: string | null; case_id: string | null; source_id: string | null }[]>`
      SELECT j.date, j.id::text AS id, j.description, a.code, a.name, l.debit::text AS debit, l.credit::text AS credit, c.name AS client, l.case_id::text AS case_id, j.source_id
      FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id JOIN ledger_accounts a ON a.id = l.ledger_account_id LEFT JOIN clients c ON c.id = l.client_id
      WHERE l.organization_id = ${org}::uuid AND j.date >= ${from}::date AND j.date <= ${to}::date ORDER BY j.date, j.created_at, l.id`,
    db.financeEntry.findMany({ where: { organizationId: org, status: { in: ["OPEN", "PARTIAL"] } }, orderBy: { dueDate: "asc" }, select: { id: true, kind: true, clientId: true, description: true, counterparty: true, amount: true, paidAmount: true, dueDate: true, nfseNumber: true } }),
    db.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month } } }),
  ]);
  // contraparte: o nome digitado ou, na falta dele, o cliente do lançamento; o CPF/CNPJ só para quem pode ver clientes
  const openClientIds = [...new Set(open.map((e) => e.clientId).filter((x): x is string => !!x))];
  const openClients = new Map((openClientIds.length ? await db.client.findMany({ where: { id: { in: openClientIds }, organizationId: org }, select: { id: true, name: true, type: true, document: true } }) : []).map((c) => [c.id, c]));
  const party = (e: { id: string; clientId: string | null; counterparty: string | null }) => {
    if (secret.entry(e.id)) return [null, null];
    const c = e.clientId ? openClients.get(e.clientId) : undefined;
    return [e.counterparty?.trim() || c?.name || null, c?.document && can(ctx, "clients:read") ? formatDocument(c.type, c.document) : null];
  };
  const files: Record<string, string> = {
    "diario.csv": csv([["Data", "Lançamento", "Histórico", "Conta", "Nome da conta", "Débito", "Crédito", "Cliente"], ...journal.map((j) => { const h = secret.line(j.case_id, j.source_id); return [formatYmd(dateToYmd(j.date)), j.id.slice(0, 8), h ? SECRET_TEXT : j.description, j.code, j.name, br(j.debit), br(j.credit), h ? null : j.client]; })]),
    "balancete.csv": csv([["Conta", "Nome", "Saldo anterior (D-C)", "Débitos", "Créditos", "Saldo final (D-C)"], ...tb.rows.map((r) => [r.code, r.name, br(r.opening), br(r.debit), br(r.credit), br(r.closing)]), ["", "TOTAL", "", br(tb.totalDebit), br(tb.totalCredit), ""]]),
    "dre.csv": csv([["Grupo", "Conta", "Nome", "Valor"], ...dre.revenue.map((l) => ["Receita", l.code, l.name, br(l.total)]), ...dre.expense.map((l) => ["Despesa", l.code, l.name, br(l.total)]), ["Resultado", "", "", br(dre.result)]]),
    "titulos-em-aberto.csv": csv([["Tipo", "Descrição", "Contraparte", "CPF/CNPJ", "Valor", "Pago", "Vencimento", "NFS-e"], ...open.map((e) => [e.kind === "RECEIVABLE" ? "A receber" : "A pagar", secret.entry(e.id) ? SECRET_TEXT : e.description, ...party(e), br(e.amount.toString()), br(e.paidAmount.toString()), formatYmd(dateToYmd(e.dueDate)), e.nfseNumber])]),
  };
  return { month, status: period?.status ?? "OPEN", files, balanced: tb.balanced };
}
