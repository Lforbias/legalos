import { db } from "@/lib/db/client";
import { dateToYmd } from "@/lib/dates/ymd";
import { reconciliationEnabled } from "@/lib/finance/flags";
import { fromCents, toCents } from "@/lib/finance/money";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { formatMoneyBR } from "@/lib/validation/money";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { hiddenCaseIds } from "./case.service";
import { isUniqueViolation } from "./db-errors";
import { userNames } from "./members";
import { staleCharges } from "./open-charges.service";

/**
 * "Conta do título": a história de um valor a receber num só lugar, e a fila do dinheiro recebido sem título.
 * Só lê (e anota o que uma pessoa resolveu): não move dinheiro nem cancela nada no provedor.
 */
const money = (d: { toString(): string }) => formatMoneyBR(d.toString());
const cents = (d: { toString(): string }) => toCents(d.toString()) ?? 0n;

export type TitleEvent = { at: Date; title: string; detail?: string };

const CHARGE_STATUS: Record<string, string> = { PENDING: "aguardando pagamento", OVERDUE: "vencida", PAID: "paga", CANCELED: "cancelada", EXPIRED: "expirada", REFUNDED: "estornada no provedor" };
const SEND_STATUS: Record<string, string> = { SENT: "enviado", FAILED: "falhou", SKIPPED: "não enviado", PENDING: "na fila" };

export async function getTitleAccount(ctx: TenantContext, entryId: string) {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const hidden = await hiddenCaseIds(ctx);
  const entry = await db.financeEntry.findFirst({
    where: { id: entryId, organizationId: org, kind: "RECEIVABLE", ...(hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {}) },
    include: { payments: true },
  });
  if (!entry) throw new NotFoundError("Lançamento a receber não encontrado.");
  const [asaas, itau, lines, notices, sends, open] = await Promise.all([
    db.feeCharge.findMany({ where: { organizationId: org, entryId, status: { not: "CREATING" } } }),
    db.feePixCharge.findMany({ where: { organizationId: org, entryId, status: { not: "CREATING" } }, include: { receipts: true } }),
    db.bankStatementLine.findMany({ where: { organizationId: org, OR: [{ matchedEntryId: entryId }, { paymentId: { in: entry.payments.map((p) => p.id) } }] } }),
    db.notification.findMany({ where: { organizationId: org, kind: "finance", link: `/financeiro/lancamentos/${entryId}` }, orderBy: { createdAt: "desc" }, take: 100, select: { title: true, createdAt: true } }),
    db.whatsappBillingSend.findMany({ where: { organizationId: org, entryId }, orderBy: { createdAt: "desc" }, take: 20, select: { status: true, createdAt: true, reason: true } }),
    staleCharges(org, entryId),
  ]);
  const names = await userNames(ctx, [entry.createdById, entry.canceledById, ...asaas.map((c) => c.createdById), ...itau.map((c) => c.createdById), ...entry.payments.flatMap((p) => [p.createdById, p.reversedById])]);
  const by = (id: string | null) => (id && names.get(id) ? `por ${names.get(id)}` : "");
  const join = (...v: (string | null | undefined)[]) => v.filter(Boolean).join(" · ");

  const events: TitleEvent[] = [{ at: entry.createdAt, title: `Título criado: ${money(entry.amount)}`, detail: by(entry.createdById) }];
  if (entry.canceledAt) events.push({ at: entry.canceledAt, title: "Título cancelado", detail: join(by(entry.canceledById), entry.canceledReason) });
  for (const c of asaas) {
    const what = c.billingType === "PIX" ? "Pix Asaas" : "Boleto Asaas";
    events.push({ at: c.createdAt, title: `${what} gerado: ${money(c.value)}`, detail: join(`situação: ${CHARGE_STATUS[c.status] ?? c.status}`, by(c.createdById)) });
    if (c.paidAt) events.push({ at: c.paidAt, title: `${what} pago: ${money(c.value)}` });
  }
  for (const c of itau) {
    const what = c.kind === "BOLECODE" ? "Boleto Itaú" : "Pix Itaú";
    events.push({ at: c.createdAt, title: `${what} gerado: ${money(c.value)}`, detail: join(`situação: ${CHARGE_STATUS[c.status] ?? c.status}`, by(c.createdById)) });
    for (const r of c.receipts) events.push({ at: r.paidAt, title: `${what} recebido: ${money(r.value)}`, detail: r.paymentId ? "" : "sem baixa neste título" });
  }
  for (const p of entry.payments) {
    events.push({ at: p.createdAt, title: `Baixa: ${money(p.amount)}`, detail: join(p.method, by(p.createdById), p.note) });
    if (p.reversedAt) events.push({ at: p.reversedAt, title: `Estorno da baixa de ${money(p.amount)}`, detail: join(by(p.reversedById), p.reversalReason) });
  }
  for (const l of lines) events.push({ at: l.matchedAt ?? l.createdAt, title: `Linha do extrato ligada: ${money(l.amount)}`, detail: join(dateToYmd(l.postedOn).split("-").reverse().join("/"), l.description) });
  // o mesmo aviso vai para várias pessoas: aparece uma vez só
  const seen = new Set<string>();
  for (const n of notices) {
    const k = `${n.title}|${n.createdAt.toISOString().slice(0, 16)}`;
    if (!seen.has(k)) { seen.add(k); events.push({ at: n.createdAt, title: "Aviso à equipe", detail: n.title }); }
  }
  for (const s of sends) events.push({ at: s.createdAt, title: `Cobrança pelo WhatsApp: ${SEND_STATUS[s.status] ?? s.status.toLowerCase()}`, detail: s.reason ?? "" });
  events.sort((a, b) => a.at.getTime() - b.at.getTime());

  return {
    events,
    settled: open.remaining <= 0n,
    openCharges: open.stale.map((c) => ({ id: c.id, provider: c.provider, label: c.label, value: money(c.value) })),
  };
}

export type UnappliedItem = {
  key: string;
  source: "Asaas" | "Itaú" | "Extrato";
  amount: string;
  receivedAt: Date;
  reason: string;
  description: string;
  clientName: string | null;
  href: string | null;
};

type Row = { key: string; entry_id: string; amount: string; received_at: Date; reversed: boolean };

/**
 * Dinheiro recebido que não virou baixa: pago em título quitado/cancelado, a mais, ou com a baixa estornada.
 * Com a conciliação ligada, inclui também os créditos do extrato ainda sem título.
 */
export async function listUnappliedMoney(ctx: TenantContext): Promise<UnappliedItem[]> {
  assertCan(ctx, "finance:read");
  const org = ctx.organizationId;
  const [asaas, itau, lines, hidden] = await Promise.all([
    db.$queryRaw<Row[]>`
      SELECT 'asaas:' || c.id AS key, c.entry_id, (c.value - COALESCE(SUM(p.amount) FILTER (WHERE p.reversed_at IS NULL), 0))::text AS amount,
        COALESCE(c.paid_at, c.created_at) AS received_at, COUNT(p.reversed_at) > 0 AS reversed
      FROM fee_charges c
      LEFT JOIN finance_payments p ON p.organization_id = c.organization_id AND p.entry_id = c.entry_id AND p.note = 'Baixa automática (Asaas ' || c.asaas_payment_id || ')'
      WHERE c.organization_id = ${org}::uuid AND c.status = 'PAID'
        AND NOT EXISTS (SELECT 1 FROM fee_money_resolutions r WHERE r.organization_id = c.organization_id AND r.source_key = 'asaas:' || c.id)
      GROUP BY c.id
      HAVING c.value > COALESCE(SUM(p.amount) FILTER (WHERE p.reversed_at IS NULL), 0)
      ORDER BY received_at DESC LIMIT 200`,
    db.$queryRaw<Row[]>`
      SELECT 'itau:' || r.id AS key, c.entry_id, (r.value - CASE WHEN p.reversed_at IS NULL THEN COALESCE(p.amount, 0) ELSE 0 END)::text AS amount,
        r.paid_at AS received_at, p.reversed_at IS NOT NULL AS reversed
      FROM fee_pix_receipts r
      JOIN fee_pix_charges c ON c.id = r.charge_id
      LEFT JOIN finance_payments p ON p.id = r.payment_id
      WHERE r.organization_id = ${org}::uuid AND (p.id IS NULL OR p.reversed_at IS NOT NULL OR r.value > p.amount)
        AND NOT EXISTS (SELECT 1 FROM fee_money_resolutions x WHERE x.organization_id = r.organization_id AND x.source_key = 'itau:' || r.id)
      ORDER BY received_at DESC LIMIT 200`,
    reconciliationEnabled() ? db.bankStatementLine.findMany({ where: { organizationId: org, direction: "RECEIVABLE", status: "PENDING" }, orderBy: { postedOn: "desc" }, take: 200 }) : [],
    hiddenCaseIds(ctx),
  ]);
  const rows = [...asaas, ...itau];
  const entries = new Map((await db.financeEntry.findMany({ where: { organizationId: org, id: { in: rows.map((r) => r.entry_id) } }, select: { id: true, description: true, status: true, caseId: true, clientId: true } })).map((e) => [e.id, e]));
  const secret = new Set(hidden);
  const clients = new Map((await db.client.findMany({ where: { organizationId: org, id: { in: [...entries.values()].flatMap((e) => (e.clientId ? [e.clientId] : [])) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));

  const items: UnappliedItem[] = [];
  for (const r of rows) {
    const e = entries.get(r.entry_id);
    if (e?.caseId && secret.has(e.caseId)) continue;
    items.push({
      key: r.key,
      source: r.key.startsWith("asaas:") ? "Asaas" : "Itaú",
      amount: fromCents(cents(r.amount)),
      receivedAt: r.received_at,
      reason: r.reversed ? "A baixa deste recebimento foi estornada" : e?.status === "CANCELED" ? "Recebido em título cancelado" : "Recebido além do que foi baixado (pago em duplicidade ou a mais)",
      description: e?.description ?? "Título não encontrado",
      clientName: e?.clientId ? (clients.get(e.clientId) ?? null) : null,
      href: e ? `/financeiro/lancamentos/${e.id}` : null,
    });
  }
  for (const l of lines) items.push({ key: `extrato:${l.id}`, source: "Extrato", amount: fromCents(cents(l.amount)), receivedAt: l.postedOn, reason: "Crédito no extrato ainda não conciliado", description: l.description, clientName: null, href: "/financeiro/conciliacao" });
  return items.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

/** Uma pessoa já devolveu ou aplicou o valor: tira da fila e registra como. Linha de extrato se resolve na conciliação. */
export async function resolveUnappliedMoney(ctx: TenantContext, key: string, note: string): Promise<void> {
  assertCan(ctx, "finance:write");
  const text = note.trim().slice(0, 500);
  if (text.length < 5) throw new ValidationError("Conte como foi resolvido (pelo menos 5 caracteres).", { note: ["Descreva a solução."] });
  const item = (await listUnappliedMoney(ctx)).find((i) => i.key === key);
  if (!item) throw new NotFoundError("Item não encontrado na fila.");
  if (item.source === "Extrato") throw new ConflictError("Crédito do extrato se resolve na conciliação.");
  try {
    await db.feeMoneyResolution.create({ data: { organizationId: ctx.organizationId, sourceKey: key, note: text, resolvedById: ctx.userId } });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("Este item já foi resolvido.");
    throw e;
  }
  await audit({ action: "finance.unapplied_money_resolved", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "fee_money", resourceId: key, metadata: { amount: item.amount, note: text }, meta: ctx.meta });
}
