import type { FinanceEntryKind, Prisma, ReviewKind } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { addMonthsClamped, fromCents } from "@/lib/finance/money";
import { centsOf, normalizeText } from "@/lib/finance/chart";
import { collectionMessage, estimateTaxes, findDuplicates, openCashEvents, patternOf, projectCash, suggestFor, type Suggestion } from "@/lib/finance/bpo";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { reconcileStatementLine } from "./bank-reconciliation.service";
import { hiddenCaseIds } from "./case.service";
import { cancelEntry, createEntry, registerPayment } from "./finance.service";
import { assertPeriodOpen, incomeStatement, periodChecklist, syncLedgerForOrg } from "./ledger.service";

/**
 * Assistente de BPO financeiro. A rotina (diária, semanal, mensal) varre o financeiro e PROPÕE: nada é lançado, cancelado
 * ou cobrado sem a decisão de uma pessoa. Cada decisão ensina o assistente (regras de classificação), e tudo fica na auditoria.
 */

export type Cadence = "DAILY" | "WEEKLY" | "MONTHLY";

export const REVIEW_KIND_LABEL: Record<ReviewKind, string> = {
  CLASSIFY_STATEMENT_LINE: "Extrato a classificar",
  OVERDUE_RECEIVABLE: "Cobrança em atraso",
  MISSING_LINK: "Falta categoria ou cliente",
  MISSING_NFSE: "NFS-e sem número",
  CASH_RISK: "Risco de caixa",
  DUPLICATE_SUSPECT: "Possível duplicidade",
  PERIOD_BLOCKER: "Fechamento do mês",
};

type Item = Prisma.ReviewItemCreateManyInput;
const OPEN_STATUSES = ["OPEN", "PARTIAL"] as const;
const text = (e: { counterparty: string | null; description: string }) => `${e.counterparty ?? ""} ${e.description}`.trim();
const bucketOf = (days: number) => (days > 60 ? "c" : days > 30 ? "b" : "a");

// ======================= aprendizado =======================

async function learn(org: string, kind: FinanceEntryKind, description: string, target: { categoryId?: string | null; costCenterId?: string | null; clientId?: string | null }, source: "LEARNED" | "MANUAL" = "LEARNED") {
  const pattern = patternOf(description);
  if (!pattern || (!target.categoryId && !target.costCenterId && !target.clientId)) return;
  const cur = await db.classificationRule.findUnique({ where: { organizationId_kind_pattern: { organizationId: org, kind, pattern } } });
  const same = cur && (cur.categoryId ?? null) === (target.categoryId ?? null) && (cur.costCenterId ?? null) === (target.costCenterId ?? null) && (cur.clientId ?? null) === (target.clientId ?? null);
  if (cur && same) await db.classificationRule.update({ where: { id: cur.id }, data: { hits: { increment: 1 }, active: true, ...(source === "MANUAL" ? { source } : {}) } });
  else if (cur) await db.classificationRule.update({ where: { id: cur.id }, data: { categoryId: target.categoryId ?? null, costCenterId: target.costCenterId ?? null, clientId: target.clientId ?? null, hits: 1, source, active: true } });
  else await db.classificationRule.create({ data: { organizationId: org, kind, pattern, categoryId: target.categoryId ?? null, costCenterId: target.costCenterId ?? null, clientId: target.clientId ?? null, source } });
}

async function classifier(org: string) {
  const [rules, history, categories, clients] = await Promise.all([
    db.classificationRule.findMany({ where: { organizationId: org, active: true }, select: { kind: true, pattern: true, categoryId: true, costCenterId: true, clientId: true, hits: true, source: true } }),
    db.financeEntry.findMany({ where: { organizationId: org, status: { not: "CANCELED" }, OR: [{ categoryId: { not: null } }, { clientId: { not: null } }] }, orderBy: { createdAt: "desc" }, take: 1500, select: { kind: true, counterparty: true, description: true, categoryId: true, costCenterId: true, clientId: true } }),
    db.financeCategory.findMany({ where: { organizationId: org, active: true, deletedAt: null }, select: { id: true, name: true } }),
    db.client.findMany({ where: { organizationId: org, deletedAt: null }, select: { id: true, name: true }, take: 5000 }),
  ]);
  const clientNames = clients.map((c) => ({ id: c.id, norm: normalizeText(c.name), name: c.name })).filter((c) => c.norm.length >= 5);
  return {
    categories,
    suggest(kind: FinanceEntryKind, txt: string): Suggestion {
      const r = rules.filter((x) => x.kind === kind);
      const h = history.filter((x) => x.kind === kind).map((x) => ({ text: text(x), categoryId: x.categoryId, costCenterId: x.costCenterId, clientId: x.clientId }));
      return suggestFor(txt, r, h, kind === "PAYABLE" ? categories : []);
    },
    clientGuess(txt: string): { id: string; name: string } | null {
      const n = ` ${normalizeText(txt)} `;
      const hit = clientNames.find((c) => n.includes(` ${c.norm} `) || n.trim() === c.norm);
      return hit ? { id: hit.id, name: hit.name } : null;
    },
  };
}

/** Sugestão de classificação para um texto (usada também na tela de lançamento). */
export async function suggestClassification(ctx: TenantContext, kind: FinanceEntryKind, description: string) {
  assertCan(ctx, "finance:read");
  const c = await classifier(ctx.organizationId);
  return c.suggest(kind, description);
}

// ======================= varreduras =======================

type MatchLine = { description: string; postedOn: Date };
type MatchEntry = { dueDate: Date; counterparty: string | null; clientId: string | null };
const NEAR_DAYS = 3;

/**
 * Valor igual não basta para aprovar em lote: exige também que o extrato cite o cliente/contraparte do título ou que a
 * data caia a poucos dias do vencimento. Extrato citando outro cliente nunca é compatível.
 */
function compatibleMatch(line: MatchLine, entry: MatchEntry, clientName: string | null, cited: { id: string } | null): boolean {
  if (cited && entry.clientId && cited.id !== entry.clientId) return false;
  const words = new Set(normalizeText(line.description).split(" "));
  const named = [clientName, entry.counterparty].some((name) => {
    const tokens = patternOf(name ?? "").split(" ").filter(Boolean);
    return tokens.length > 0 && tokens.filter((t) => words.has(t)).length >= Math.min(2, tokens.length);
  });
  return named || Math.abs(entry.dueDate.getTime() - line.postedOn.getTime()) <= NEAR_DAYS * 86_400_000;
}

async function scanStatementLines(org: string): Promise<Item[]> {
  if (!reconciliationEnabled()) return [];
  const lines = await db.bankStatementLine.findMany({ where: { organizationId: org, status: "PENDING" }, orderBy: { postedOn: "desc" }, take: 300, include: { import: { select: { id: true, accountId: true } } } });
  if (!lines.length) return [];
  const have = new Set((await db.reviewItem.findMany({ where: { organizationId: org, dedupeKey: { in: lines.map((l) => `line:${l.id}`) } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey));
  const fresh = lines.filter((l) => !have.has(`line:${l.id}`));
  if (!fresh.length) return [];
  const [open, cls] = await Promise.all([
    db.financeEntry.findMany({ where: { organizationId: org, status: { in: [...OPEN_STATUSES] } }, orderBy: { dueDate: "desc" }, take: 3000, select: { id: true, kind: true, description: true, counterparty: true, amount: true, paidAmount: true, dueDate: true, accountId: true, clientId: true, caseId: true } }),
    classifier(org),
  ]);
  const clientName = new Map((await db.client.findMany({ where: { organizationId: org, id: { in: [...new Set(open.map((e) => e.clientId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  const out: Item[] = [];
  for (const l of fresh) {
    const cents = centsOf(l.amount);
    const lineText = l.description;
    const cands = open.filter((e) => e.kind === l.direction && (e.accountId === null || e.accountId === l.import.accountId) && centsOf(e.amount) - centsOf(e.paidAmount) >= cents);
    const exact = cands.filter((e) => centsOf(e.amount) - centsOf(e.paidAmount) === cents);
    const near = (list: typeof cands) => [...list].sort((a, b) => Math.abs(a.dueDate.getTime() - l.postedOn.getTime()) - Math.abs(b.dueDate.getTime() - l.postedOn.getTime()));
    const pat = patternOf(lineText);
    const byName = (list: typeof cands) => (pat ? list.filter((e) => normalizeText(text(e)).includes(pat.split(" ")[0]!)) : []);
    let suggestion: Record<string, unknown>;
    let confidence: number;
    let title: string;
    const pick = exact.length === 1 ? exact[0]! : byName(exact)[0] ?? (exact.length ? near(exact)[0]! : null);
    if (pick) {
      const sure = exact.length === 1 && compatibleMatch(l, pick, clientName.get(pick.clientId ?? "") ?? null, cls.clientGuess(lineText));
      confidence = sure ? 92 : byName(exact).length ? 85 : 68;
      suggestion = { type: "MATCH", importId: l.import.id, entryId: pick.id, entryDescription: pick.description, entryDue: dateToYmd(pick.dueDate), kind: l.direction, caseId: pick.caseId };
      title = `${l.direction === "RECEIVABLE" ? "Entrada" : "Saída"} de ${fromCents(cents)} casa com "${pick.description}"`;
    } else {
      const s = cls.suggest(l.direction, lineText);
      const guess = l.direction === "RECEIVABLE" ? cls.clientGuess(lineText) : null;
      confidence = guess && !s.categoryId ? 55 : s.confidence;
      suggestion = { type: "CREATE", importId: l.import.id, kind: l.direction, categoryId: s.categoryId, costCenterId: s.costCenterId, clientId: s.clientId ?? guess?.id ?? null, clientName: guess?.name ?? null, reason: guess && !s.categoryId ? `O texto cita o cliente ${guess.name}.` : s.reason, source: s.source };
      title = `${l.direction === "RECEIVABLE" ? "Entrada" : "Saída"} sem lançamento: ${lineText.slice(0, 80)}`;
    }
    out.push({ organizationId: org, kind: "CLASSIFY_STATEMENT_LINE", subjectType: "bank_statement_line", subjectId: l.id, dedupeKey: `line:${l.id}`, title, detail: `${dateToYmd(l.postedOn)} · ${lineText}`.slice(0, 300), suggestion: suggestion as Prisma.InputJsonValue, confidence, amount: l.amount });
  }
  return out;
}

async function scanOverdue(org: string, today: string, officeName: string): Promise<Item[]> {
  const rows = await db.financeEntry.findMany({ where: { organizationId: org, kind: "RECEIVABLE", status: { in: [...OPEN_STATUSES] }, dueDate: { lte: ymdToDate(addDays(today, -7)) } }, orderBy: { dueDate: "asc" }, take: 300 });
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((r) => r.clientId).filter((x): x is string => !!x))];
  const clients = ids.length ? await db.client.findMany({ where: { id: { in: ids }, organizationId: org }, select: { id: true, name: true, phone: true } }) : [];
  const byId = new Map(clients.map((c) => [c.id, c]));
  return rows.map((e) => {
    const days = Math.round((ymdToDate(today).getTime() - e.dueDate.getTime()) / 86400000);
    const open = centsOf(e.amount) - centsOf(e.paidAmount);
    const c = e.clientId ? byId.get(e.clientId) : undefined;
    const name = c?.name ?? e.counterparty ?? "Cliente";
    const msg = collectionMessage({ clientName: name, description: e.description, amount: fromCents(open), dueDate: dateToYmd(e.dueDate), daysLate: days, officeName });
    return { organizationId: org, kind: "OVERDUE_RECEIVABLE" as const, subjectType: "finance_entry", subjectId: e.id, dedupeKey: `overdue:${e.id}:${bucketOf(days)}`, title: `${name}: ${fromCents(open)} vencido há ${days} dias`, detail: e.description, suggestion: { entryId: e.id, clientId: e.clientId, caseId: e.caseId, daysLate: days, tone: msg.tone, message: msg.text, phone: c?.phone ?? null } as Prisma.InputJsonValue, confidence: null, amount: fromCents(open) };
  });
}

async function scanMissingLinks(org: string, today: string): Promise<Item[]> {
  const rows = await db.financeEntry.findMany({
    where: { organizationId: org, status: { not: "CANCELED" }, issueDate: { gte: ymdToDate(addDays(today, -120)) }, OR: [{ categoryId: null }, { kind: "RECEIVABLE", type: "FEE", clientId: null }] },
    orderBy: { issueDate: "desc" }, take: 200,
  });
  if (!rows.length) return [];
  const cls = await classifier(org);
  return rows.map((e) => {
    const s = cls.suggest(e.kind, text(e));
    const guess = e.kind === "RECEIVABLE" && !e.clientId ? cls.clientGuess(text(e)) : null;
    const missing = [!e.categoryId ? "categoria" : null, e.kind === "RECEIVABLE" && e.type === "FEE" && !e.clientId ? "cliente" : null].filter(Boolean).join(" e ");
    return { organizationId: org, kind: "MISSING_LINK" as const, subjectType: "finance_entry", subjectId: e.id, dedupeKey: `link:${e.id}`, title: `Falta ${missing}: ${e.description.slice(0, 80)}`, detail: e.counterparty, suggestion: { entryId: e.id, caseId: e.caseId, kind: e.kind, categoryId: e.categoryId ?? s.categoryId, costCenterId: e.costCenterId ?? s.costCenterId, clientId: e.clientId ?? s.clientId ?? guess?.id ?? null, clientName: guess?.name ?? null, reason: s.reason, needsCategory: !e.categoryId, needsClient: e.kind === "RECEIVABLE" && e.type === "FEE" && !e.clientId } as Prisma.InputJsonValue, confidence: s.confidence || (guess ? 55 : 0), amount: e.amount };
  });
}

async function scanNfse(org: string, today: string): Promise<Item[]> {
  const rows = await db.$queryRaw<{ id: string; description: string; amount: string; client_id: string | null; case_id: string | null }[]>`
    SELECT DISTINCT e.id::text AS id, e.description, e.amount::text AS amount, e.client_id::text AS client_id, e.case_id::text AS case_id
    FROM finance_entries e JOIN finance_payments p ON p.entry_id = e.id AND p.reversed_at IS NULL
    WHERE e.organization_id = ${org}::uuid AND e.kind = 'RECEIVABLE' AND e.type = 'FEE' AND e.status <> 'CANCELED' AND e.nfse_number IS NULL AND p.paid_on >= ${addDays(today, -60)}::date LIMIT 200`;
  return rows.map((e) => ({ organizationId: org, kind: "MISSING_NFSE" as const, subjectType: "finance_entry", subjectId: e.id, dedupeKey: `nfse:${e.id}`, title: `Emitir NFS-e: ${e.description.slice(0, 80)}`, detail: "Honorário recebido sem número de nota informado.", suggestion: { entryId: e.id, caseId: e.case_id } as Prisma.InputJsonValue, confidence: null, amount: e.amount }));
}

async function scanDuplicates(org: string, today: string): Promise<Item[]> {
  const rows = await db.financeEntry.findMany({ where: { organizationId: org, status: { not: "CANCELED" }, issueDate: { gte: ymdToDate(addDays(today, -60)) } }, select: { id: true, kind: true, counterparty: true, description: true, amount: true, dueDate: true, groupId: true, caseId: true, invoiceId: true } });
  const out: Item[] = [];
  for (const kind of ["PAYABLE", "RECEIVABLE"] as const) {
    const list = rows.filter((r) => r.kind === kind && (r.counterparty || r.description));
    const meta = new Map(list.map((r) => [r.id, r]));
    const pairs = findDuplicates(list.map((r) => ({ id: r.id, counterparty: r.counterparty ?? "", description: r.description, cents: centsOf(r.amount), date: dateToYmd(r.dueDate) })));
    for (const p of pairs) {
      const a = meta.get(p.keep.id)!;
      const b = meta.get(p.suspect.id)!;
      if (a.groupId && a.groupId === b.groupId) continue; // parcelas do mesmo parcelamento
      out.push({ organizationId: org, kind: "DUPLICATE_SUSPECT", subjectType: "finance_entry", subjectId: b.id, dedupeKey: `dup:${b.id}`, title: `Possível duplicidade: ${b.description.slice(0, 70)}`, detail: `Mesmo valor e mesma contraparte de outro lançamento em ${p.keep.date}.`, suggestion: { keepId: a.id, cancelId: b.id, caseId: b.caseId } as Prisma.InputJsonValue, confidence: 70, amount: fromCents(p.suspect.cents) });
    }
  }
  return out;
}

async function bankBalanceCents(org: string): Promise<bigint> {
  const r = await db.$queryRaw<{ total: string }[]>`
    SELECT COALESCE(SUM(a.initial_balance + COALESCE(m.net, 0)), 0)::text AS total FROM finance_accounts a
    LEFT JOIN (SELECT p.account_id, SUM(CASE WHEN e.kind = 'RECEIVABLE' THEN p.amount ELSE -p.amount END) AS net FROM finance_payments p JOIN finance_entries e ON e.id = p.entry_id WHERE p.organization_id = ${org}::uuid AND p.reversed_at IS NULL GROUP BY p.account_id) m ON m.account_id = a.id
    WHERE a.organization_id = ${org}::uuid AND a.deleted_at IS NULL AND a.active`;
  return centsOf(r[0]?.total);
}

/** Projeta o caixa dos próximos dias: saldo atual + a receber a vencer − a pagar (vencidos a pagar saem hoje; vencidos a receber não contam). */
export async function projectOrgCash(org: string, today: string, days = 60) {
  const [start, open] = await Promise.all([
    bankBalanceCents(org),
    db.financeEntry.findMany({ where: { organizationId: org, status: { in: [...OPEN_STATUSES] }, dueDate: { lte: ymdToDate(addDays(today, days)) } }, select: { kind: true, amount: true, paidAmount: true, dueDate: true } }),
  ]);
  const { events, ...sides } = openCashEvents(open.map((e) => ({ payable: e.kind === "PAYABLE", due: dateToYmd(e.dueDate), cents: centsOf(e.amount) - centsOf(e.paidAmount) })), today);
  return { start, ...sides, ...projectCash(start, events) };
}

async function scanCash(org: string, today: string): Promise<{ items: Item[]; healthy: boolean }> {
  const p = await projectOrgCash(org, today, 45);
  if (!p.firstNegative) return { items: [], healthy: true };
  const when = p.firstNegative === "hoje" ? today : p.firstNegative;
  return {
    healthy: false,
    items: [{ organizationId: org, kind: "CASH_RISK", subjectType: "organization", subjectId: org, dedupeKey: `cash:${when}`, title: when === today ? "O caixa já está negativo" : `O caixa pode ficar negativo em ${when.slice(8)}/${when.slice(5, 7)}`, detail: "Considera o saldo das contas, o que vence a receber e o que vence a pagar. Receitas vencidas não entram.", suggestion: { firstNegative: when, minBalance: fromCents(p.minBalance), minDate: p.minDate, startBalance: fromCents(p.start) } as Prisma.InputJsonValue, confidence: null, amount: fromCents(p.minBalance) }],
  };
}

/** Itens pendentes cujo motivo deixou de existir (título pago, linha conciliada, nota informada…) saem sozinhos da fila. */
async function autoResolve(org: string, today: string, cashHealthy: boolean): Promise<number> {
  const pending = await db.reviewItem.findMany({ where: { organizationId: org, status: "PENDING" }, select: { id: true, kind: true, subjectId: true, dedupeKey: true } });
  if (!pending.length) return 0;
  const by = (k: ReviewKind) => pending.filter((p) => p.kind === k);
  const stale: string[] = [];
  const lineIds = by("CLASSIFY_STATEMENT_LINE").map((p) => p.subjectId);
  if (lineIds.length) {
    const still = new Set((await db.bankStatementLine.findMany({ where: { organizationId: org, id: { in: lineIds }, status: "PENDING" }, select: { id: true } })).map((l) => l.id));
    stale.push(...by("CLASSIFY_STATEMENT_LINE").filter((p) => !still.has(p.subjectId)).map((p) => p.id));
  }
  const entryIds = [...by("OVERDUE_RECEIVABLE"), ...by("MISSING_LINK"), ...by("MISSING_NFSE"), ...by("DUPLICATE_SUSPECT")].map((p) => p.subjectId);
  if (entryIds.length) {
    const entries = new Map((await db.financeEntry.findMany({ where: { organizationId: org, id: { in: entryIds } }, select: { id: true, status: true, categoryId: true, clientId: true, kind: true, type: true, nfseNumber: true } })).map((e) => [e.id, e]));
    for (const p of by("OVERDUE_RECEIVABLE")) { const e = entries.get(p.subjectId); if (!e || e.status === "PAID" || e.status === "CANCELED") stale.push(p.id); }
    for (const p of by("MISSING_LINK")) { const e = entries.get(p.subjectId); if (!e || e.status === "CANCELED" || (e.categoryId && (e.kind !== "RECEIVABLE" || e.type !== "FEE" || e.clientId))) stale.push(p.id); }
    for (const p of by("MISSING_NFSE")) { const e = entries.get(p.subjectId); if (!e || e.nfseNumber || e.status === "CANCELED") stale.push(p.id); }
    for (const p of by("DUPLICATE_SUSPECT")) { const e = entries.get(p.subjectId); if (!e || e.status === "CANCELED") stale.push(p.id); }
  }
  if (cashHealthy) stale.push(...by("CASH_RISK").map((p) => p.id));
  for (const p of by("PERIOD_BLOCKER")) {
    const m = p.dedupeKey.replace("close:", "");
    const per = await db.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month: m } }, select: { status: true } });
    if (per?.status === "CLOSED") stale.push(p.id);
  }
  void today;
  if (!stale.length) return 0;
  await db.reviewItem.updateMany({ where: { organizationId: org, id: { in: stale }, status: "PENDING" }, data: { status: "DISMISSED", resolvedAt: new Date(), resolutionNote: "Resolvido fora do assistente." } });
  return stale.length;
}

export type RoutineSummary = { cadence: Cadence; created: Partial<Record<ReviewKind, number>>; createdTotal: number; autoResolved: number; pending: number; ledger: { created: number; replaced: number; reversed: number; removed: number; blocked: number } };

/** Rotina do assistente para um escritório. Idempotente: o mesmo apontamento nunca é duplicado. */
export async function runBpoForOrg(org: string, timezone: string, cadence: Cadence, userId: string | null = null): Promise<RoutineSummary> {
  const today = todayYmd(timezone);
  const orgRow = await db.organization.findUnique({ where: { id: org }, select: { name: true } });
  const ledger = await syncLedgerForOrg(org, userId, timezone);
  const lists: Item[][] = [await scanStatementLines(org), await scanMissingLinks(org, today), await scanDuplicates(org, today), await scanOverdue(org, today, orgRow?.name ?? "")];
  let cashHealthy = false;
  if (cadence !== "DAILY") {
    lists.push(await scanNfse(org, today));
    const c = await scanCash(org, today);
    cashHealthy = c.healthy;
    lists.push(c.items);
  } else {
    cashHealthy = false;
  }
  if (cadence === "MONTHLY" && Number(today.slice(8)) >= 5) {
    const prev = addMonthsClamped(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
    const per = await db.accountingPeriod.findUnique({ where: { organizationId_month: { organizationId: org, month: prev } }, select: { status: true } });
    if (per?.status !== "CLOSED") lists.push([{ organizationId: org, kind: "PERIOD_BLOCKER", subjectType: "accounting_period", subjectId: prev, dedupeKey: `close:${prev}`, title: `Fechar o mês ${prev.slice(5)}/${prev.slice(0, 4)}`, detail: "Confira as pendências e feche para travar os números e liberar o pacote do contador.", suggestion: { month: prev } as Prisma.InputJsonValue, confidence: null }]);
  }
  const created: Partial<Record<ReviewKind, number>> = {};
  let createdTotal = 0;
  for (const list of lists) {
    if (!list.length) continue;
    const have = new Set((await db.reviewItem.findMany({ where: { organizationId: org, dedupeKey: { in: list.map((i) => i.dedupeKey) } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey));
    const fresh = list.filter((i) => !have.has(i.dedupeKey));
    if (!fresh.length) continue;
    const r = await db.reviewItem.createMany({ data: fresh, skipDuplicates: true });
    createdTotal += r.count;
    for (const i of fresh) created[i.kind] = (created[i.kind] ?? 0) + 1;
  }
  const autoResolved = await autoResolve(org, today, cashHealthy);
  const pending = await db.reviewItem.count({ where: { organizationId: org, status: "PENDING" } });
  const summary: RoutineSummary = { cadence, created, createdTotal, autoResolved, pending, ledger: { created: ledger.created, replaced: ledger.replaced, reversed: ledger.reversed, removed: ledger.removed, blocked: ledger.blocked } };
  await db.bpoRun.create({ data: { organizationId: org, cadence, summary: summary as unknown as Prisma.InputJsonValue, createdById: userId } });
  return summary;
}

export async function runBpoRoutine(ctx: TenantContext, cadence: Cadence) {
  assertCan(ctx, "finance:write");
  const s = await runBpoForOrg(ctx.organizationId, ctx.timezone, cadence, ctx.userId);
  await audit({ action: "bpo.run", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "organization", resourceId: ctx.organizationId, metadata: { cadence, created: s.createdTotal, resolved: s.autoResolved }, meta: ctx.meta });
  return s;
}

/** Cron: roda a rotina em todos os escritórios que usam o financeiro. */
export async function runBpoAll(cadence: Cadence) {
  const orgs = await db.financeAccount.findMany({ where: { deletedAt: null }, distinct: ["organizationId"], select: { organizationId: true, organization: { select: { timezone: true } } }, take: 500 });
  const report = { orgs: 0, created: 0, errors: 0 };
  for (const o of orgs) {
    report.orgs++;
    try {
      const s = await runBpoForOrg(o.organizationId, o.organization.timezone, cadence, null);
      report.created += s.createdTotal;
    } catch (e) {
      report.errors++;
      console.error("bpo.run_failed", o.organizationId, e instanceof Error ? e.message : e);
    }
  }
  return report;
}

// ======================= fila e decisões =======================

type Suggested = { caseId?: string | null; entryId?: string | null; keepId?: string | null; cancelId?: string | null };

/** Itens que citam processo sigiloso sem acesso — pelo processo da sugestão ou pelo lançamento que ela menciona. */
async function hiddenReviewIds(ctx: TenantContext, rows: { id: string; subjectType: string; subjectId: string; suggestion: unknown }[]): Promise<Set<string>> {
  const hidden = await hiddenCaseIds(ctx);
  if (!hidden.length || !rows.length) return new Set();
  const refs = rows.map((r) => {
    const s = (r.suggestion ?? {}) as Suggested;
    return { id: r.id, caseId: s.caseId, entries: [r.subjectType === "finance_entry" ? r.subjectId : null, s.entryId, s.keepId, s.cancelId].filter((x): x is string => !!x) };
  });
  const secret = new Set((await db.financeEntry.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(refs.flatMap((r) => r.entries))] }, caseId: { in: hidden } }, select: { id: true } })).map((e) => e.id));
  const cases = new Set(hidden);
  return new Set(refs.filter((r) => (r.caseId && cases.has(r.caseId)) || r.entries.some((e) => secret.has(e))).map((r) => r.id));
}

export async function listReviewItems(ctx: TenantContext, f: { status?: "PENDING" | "DONE"; kind?: ReviewKind } = {}) {
  assertCan(ctx, "finance:read");
  const rows = await db.reviewItem.findMany({
    where: { organizationId: ctx.organizationId, ...(f.kind ? { kind: f.kind } : {}), status: f.status === "DONE" ? { not: "PENDING" } : "PENDING" },
    orderBy: f.status === "DONE" ? { resolvedAt: "desc" } : [{ createdAt: "desc" }], take: 300,
  });
  const hidden = await hiddenReviewIds(ctx, rows);
  return rows
    .filter((r) => !hidden.has(r.id))
    .map((r) => ({ ...r, amount: r.amount?.toString() ?? null, suggestion: (r.suggestion ?? null) as Record<string, unknown> | null }));
}

export async function reviewCounts(ctx: TenantContext) {
  assertCan(ctx, "finance:read");
  const rows = await db.reviewItem.groupBy({ by: ["kind"], where: { organizationId: ctx.organizationId, status: "PENDING" }, _count: true });
  return Object.fromEntries(rows.map((r) => [r.kind, r._count])) as Partial<Record<ReviewKind, number>>;
}

export type ReviewDecision = { categoryId?: string; costCenterId?: string; clientId?: string; nfseNumber?: string; note?: string };

async function assertReviewVisible(ctx: TenantContext, id: string) {
  const item = await db.reviewItem.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { id: true, subjectType: true, subjectId: true, suggestion: true } });
  if (item && (await hiddenReviewIds(ctx, [item])).size) throw new NotFoundError("Item não encontrado.");
}

async function finish(ctx: TenantContext, id: string, status: "APPROVED" | "REJECTED" | "DISMISSED", note?: string) {
  const res = await db.reviewItem.updateMany({ where: { id, organizationId: ctx.organizationId, status: "PENDING" }, data: { status, resolvedAt: new Date(), resolvedById: ctx.userId, resolutionNote: note?.slice(0, 500) ?? null } });
  if (res.count === 0) throw new ConflictError("Este item já foi tratado.");
  await audit({ action: `bpo.review_${status.toLowerCase()}`, organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "review_item", resourceId: id, meta: ctx.meta });
}

const BR = (c: bigint) => fromCents(c).replace(".", ",");

/** Aprova a proposta do assistente (podendo corrigir categoria/centro/cliente). Só aqui as coisas realmente acontecem. */
export async function approveReview(ctx: TenantContext, id: string, d: ReviewDecision = {}) {
  assertCan(ctx, "finance:write");
  const item = await db.reviewItem.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!item) throw new NotFoundError("Item não encontrado.");
  await assertReviewVisible(ctx, id);
  if (item.status !== "PENDING") throw new ConflictError("Este item já foi tratado.");
  const s = (item.suggestion ?? {}) as Record<string, string | null | undefined>;
  const org = ctx.organizationId;

  if (item.kind === "CLASSIFY_STATEMENT_LINE") {
    if (s.type === "MATCH") {
      await reconcileStatementLine(ctx, s.importId!, item.subjectId, s.entryId!);
    } else {
      const line = await db.bankStatementLine.findFirst({ where: { id: item.subjectId, organizationId: org }, include: { import: { select: { accountId: true, fileName: true } } } });
      if (!line || line.status !== "PENDING") throw new ConflictError("Esta linha do extrato já foi tratada.");
      const categoryId = d.categoryId ?? s.categoryId ?? "";
      const costCenterId = d.costCenterId ?? s.costCenterId ?? "";
      const clientId = d.clientId ?? s.clientId ?? "";
      if (line.direction === "PAYABLE" && !categoryId) throw new ValidationError("Escolha a categoria para lançar esta saída.", { categoryId: ["Escolha a categoria."] });
      const claimed = await db.bankStatementLine.updateMany({ where: { id: line.id, organizationId: org, status: "PENDING" }, data: { status: "MATCHED", matchedAt: new Date() } });
      if (!claimed.count) throw new ConflictError("Esta linha do extrato já foi tratada.");
      const ymd = dateToYmd(line.postedOn);
      let entryId: string | null = null;
      try {
        const e = await createEntry(ctx, { kind: line.direction, type: line.direction === "PAYABLE" ? "EXPENSE" : clientId ? "FEE" : "OTHER", description: line.description.slice(0, 200), amount: BR(centsOf(line.amount)), issueDate: ymd, dueDate: ymd, accountId: line.import.accountId, categoryId, costCenterId, clientId, caseId: "", counterparty: line.description.slice(0, 160), notes: "Lançado pelo assistente a partir do extrato.", installments: "1" });
        entryId = e.id;
        const p = await registerPayment(ctx, e.id, { amount: BR(centsOf(line.amount)), paidOn: ymd, accountId: line.import.accountId, method: "Extrato", note: `Conciliado pelo assistente (${line.import.fileName})`.slice(0, 500) });
        await db.bankStatementLine.update({ where: { id: line.id }, data: { matchedEntryId: e.id, paymentId: p.id } });
      } catch (err) {
        await db.bankStatementLine.updateMany({ where: { id: line.id, organizationId: org }, data: { status: "PENDING", matchedAt: null, matchedEntryId: null } });
        if (entryId) await cancelEntry(ctx, entryId, "Falha ao conciliar pelo assistente").catch(() => undefined);
        throw err;
      }
      await learn(org, line.direction, line.description, { categoryId: categoryId || null, costCenterId: costCenterId || null, clientId: clientId || null });
    }
  } else if (item.kind === "MISSING_LINK") {
    const e = await db.financeEntry.findFirst({ where: { id: item.subjectId, organizationId: org } });
    if (!e) throw new NotFoundError("Lançamento não encontrado.");
    if (e.status === "CANCELED") throw new ConflictError("O lançamento foi cancelado.");
    const categoryId = d.categoryId ?? s.categoryId ?? null;
    const clientId = d.clientId ?? s.clientId ?? null;
    const costCenterId = d.costCenterId ?? s.costCenterId ?? e.costCenterId ?? null;
    if (s.needsCategory && !categoryId) throw new ValidationError("Escolha a categoria.", { categoryId: ["Escolha a categoria."] });
    if (s.needsClient && !clientId) throw new ValidationError("Escolha o cliente.", { clientId: ["Escolha o cliente."] });
    await assertPeriodOpen(org, dateToYmd(e.issueDate));
    if (categoryId && !(await db.financeCategory.findFirst({ where: { id: categoryId, organizationId: org, deletedAt: null }, select: { id: true } }))) throw new ValidationError("Categoria não encontrada.");
    if (clientId && !(await db.client.findFirst({ where: { id: clientId, organizationId: org, deletedAt: null }, select: { id: true } }))) throw new ValidationError("Cliente não encontrado.");
    await db.financeEntry.update({ where: { id: e.id }, data: { categoryId: categoryId ?? e.categoryId, clientId: clientId ?? e.clientId, costCenterId } });
    await audit({ action: "finance.entry_update", organizationId: org, userId: ctx.userId, resourceType: "finance_entry", resourceId: e.id, metadata: { via: "assistente" }, meta: ctx.meta });
    await learn(org, e.kind, text(e), { categoryId: categoryId ?? e.categoryId, costCenterId, clientId: e.kind === "RECEIVABLE" ? (clientId ?? e.clientId) : null });
  } else if (item.kind === "MISSING_NFSE") {
    const n = (d.nfseNumber ?? "").trim();
    if (n.length < 1 || n.length > 40) throw new ValidationError("Informe o número da NFS-e.", { nfseNumber: ["Informe o número da nota."] });
    const r = await db.financeEntry.updateMany({ where: { id: item.subjectId, organizationId: org }, data: { nfseNumber: n } });
    if (!r.count) throw new NotFoundError("Lançamento não encontrado.");
  } else if (item.kind === "DUPLICATE_SUSPECT") {
    await cancelEntry(ctx, s.cancelId ?? item.subjectId, "Duplicidade confirmada pelo assistente");
  } else if (item.kind === "PERIOD_BLOCKER") {
    const c = await periodChecklist(ctx, s.month ?? item.subjectId);
    if (!c.canClose) throw new ConflictError("O mês ainda tem pendências. Abra o Fechamento para resolver.");
    throw new ConflictError("Use o botão Fechar mês na tela de Fechamento.");
  }
  // cobrança, risco de caixa: "aprovar" = ciente/feito (o assistente não envia nem movimenta nada sozinho)
  await finish(ctx, id, "APPROVED", d.note);
  return { ok: true };
}

export async function rejectReview(ctx: TenantContext, id: string, note?: string) {
  assertCan(ctx, "finance:write");
  await assertReviewVisible(ctx, id);
  await finish(ctx, id, "REJECTED", note);
}

export async function dismissReview(ctx: TenantContext, id: string, note?: string) {
  assertCan(ctx, "finance:write");
  await assertReviewVisible(ctx, id);
  await finish(ctx, id, "DISMISSED", note);
}

async function stillCompatible(org: string, cls: Awaited<ReturnType<typeof classifier>>, lineId: string, entryId: string): Promise<boolean> {
  const [line, entry] = await Promise.all([
    db.bankStatementLine.findFirst({ where: { id: lineId, organizationId: org }, select: { description: true, postedOn: true } }),
    db.financeEntry.findFirst({ where: { id: entryId, organizationId: org }, select: { dueDate: true, counterparty: true, clientId: true } }),
  ]);
  if (!line || !entry) return false;
  const client = entry.clientId ? await db.client.findFirst({ where: { id: entry.clientId, organizationId: org }, select: { name: true } }) : null;
  return compatibleMatch(line, entry, client?.name ?? null, cls.clientGuess(line.description));
}

/** Aprova de uma vez os itens de alta confiança (≥ 90) de extrato — o resto continua esperando o humano. */
export async function approveConfident(ctx: TenantContext, minConfidence = 90) {
  assertCan(ctx, "finance:write");
  const items = await db.reviewItem.findMany({ where: { organizationId: ctx.organizationId, status: "PENDING", kind: "CLASSIFY_STATEMENT_LINE", confidence: { gte: Math.max(90, minConfidence) } }, take: 50 });
  const hidden = await hiddenReviewIds(ctx, items);
  const cls = await classifier(ctx.organizationId);
  let ok = 0;
  const failed: string[] = [];
  for (const i of items) {
    if (hidden.has(i.id)) continue;
    try {
      const s = (i.suggestion ?? {}) as { type?: string; kind?: string; categoryId?: string | null; entryId?: string };
      if (s.type === "CREATE" && s.kind === "PAYABLE" && !s.categoryId) continue;
      // reconfere na hora: apontamentos antigos ganharam confiança alta só pelo valor
      if (s.type === "MATCH" && !(await stillCompatible(ctx.organizationId, cls, i.subjectId, s.entryId ?? ""))) {
        await db.reviewItem.update({ where: { id: i.id }, data: { confidence: 68 } });
        continue;
      }
      await approveReview(ctx, i.id);
      ok++;
    } catch (e) {
      failed.push(e instanceof Error ? e.message : "erro");
    }
  }
  return { approved: ok, failed: failed.length };
}

// ======================= painel do assistente =======================

export async function assistantOverview(ctx: TenantContext, opts: { regime?: "SIMPLES_IV" | "PRESUMIDO"; issBp?: number; base?: "COMPETENCIA" | "RECEBIDO" } = {}) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const today = todayYmd(ctx.timezone);
  const month = today.slice(0, 7);
  const [counts, lastRun, cash, rev, rev12, overdue] = await Promise.all([
    reviewCounts(ctx),
    db.bpoRun.findFirst({ where: { organizationId: org }, orderBy: { createdAt: "desc" } }),
    projectOrgCash(org, today, 45),
    incomeStatement(ctx, { from: `${month}-01`, to: today }),
    incomeStatement(ctx, { from: `${addMonthsClamped(`${month}-01`, -12)}`, to: addDays(`${month}-01`, -1) }),
    db.$queryRaw<{ n: bigint; total: string }[]>`SELECT count(*) AS n, COALESCE(SUM(amount - paid_amount), 0)::text AS total FROM finance_entries WHERE organization_id = ${org}::uuid AND kind = 'RECEIVABLE' AND status IN ('OPEN', 'PARTIAL') AND due_date < ${today}::date`,
  ]);
  // receita do mês em parcelas que só vencem depois dele e o que de fato entrou no mês (reembolso de despesa não é receita)
  const nextMonth = addMonthsClamped(`${month}-01`, 1);
  const [future, received] = await Promise.all([
    db.financeEntry.aggregate({ where: { organizationId: org, kind: "RECEIVABLE", type: { not: "EXPENSE" }, status: { not: "CANCELED" }, issueDate: { gte: ymdToDate(`${month}-01`), lte: ymdToDate(today) }, dueDate: { gte: ymdToDate(nextMonth) } }, _sum: { amount: true } }),
    db.financePayment.aggregate({ where: { organizationId: org, reversedAt: null, paidOn: { gte: ymdToDate(`${month}-01`), lte: ymdToDate(today) }, entry: { kind: "RECEIVABLE", type: { not: "EXPENSE" }, status: { not: "CANCELED" } } }, _sum: { amount: true } }),
  ]);
  const base = opts.base ?? "COMPETENCIA";
  const receivedCents = centsOf(received._sum.amount);
  const monthRevenue = base === "RECEBIDO" ? receivedCents : centsOf(rev.totalRevenue);
  const rbt12 = centsOf(rev12.totalRevenue);
  const tax = estimateTaxes({ regime: opts.regime ?? "SIMPLES_IV", monthRevenue, rbt12, issBp: opts.issBp });
  return {
    counts, total: Object.values(counts).reduce((a, n) => a + (n ?? 0), 0),
    lastRun: lastRun ? { cadence: lastRun.cadence, at: lastRun.createdAt.toISOString(), summary: lastRun.summary as unknown as RoutineSummary } : null,
    cash: { start: fromCents(cash.start), minBalance: fromCents(cash.minBalance), minDate: cash.minDate, firstNegative: cash.firstNegative, endBalance: fromCents(cash.endBalance), toReceive: fromCents(cash.toReceive), toPay: fromCents(cash.toPay), overdueLeftOut: fromCents(cash.overdueLeftOut) },
    overdueReceivable: { count: Number(overdue[0]?.n ?? 0), total: overdue[0]?.total ?? "0" },
    monthRevenue: rev.totalRevenue, monthExpense: rev.totalExpense, monthResult: rev.result,
    tax: { base, baseAmount: fromCents(monthRevenue), futureDue: fromCents(centsOf(future._sum.amount)), received: fromCents(receivedCents), regime: tax.regime, total: fromCents(tax.total), effectivePct: tax.effectiveBp / 100, dueDay: tax.dueDay, notes: tax.notes, lines: tax.lines.map((l) => ({ name: l.name, base: fromCents(l.base), amount: fromCents(l.amount) })), rbt12: fromCents(rbt12) },
  };
}

export async function setEntryNfse(ctx: TenantContext, entryId: string, number: string) {
  assertCan(ctx, "finance:write");
  const n = number.trim();
  if (n.length > 40) throw new ValidationError("Número muito longo.", { nfseNumber: ["Máximo de 40 caracteres."] });
  const r = await db.financeEntry.updateMany({ where: { id: entryId, organizationId: ctx.organizationId, status: { not: "CANCELED" } }, data: { nfseNumber: n || null } });
  if (!r.count) throw new NotFoundError("Lançamento não encontrado.");
  await audit({ action: "finance.entry_nfse", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "finance_entry", resourceId: entryId, metadata: { nfseNumber: n || null }, meta: ctx.meta });
}
