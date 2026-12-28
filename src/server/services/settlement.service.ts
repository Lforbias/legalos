import { db } from "@/lib/db/client";
import { dateToYmd, formatYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { diffDays } from "@/lib/dates/ymd";
import { centsBR, formatBp, overdueSummary, parcelState, parsePercentBp, PENALTY_BASE_LABEL, percentOf, reportUntil, type PenaltyBase } from "@/lib/finance/settlement";
import { fromCents, toCents } from "@/lib/finance/money";
import { NotFoundError, ValidationError } from "@/lib/permissions/check";
import { parseMoneyBR } from "@/lib/validation/money";
import { settlementSchema } from "@/modules/settlements/schemas";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseVisibility, logCaseEvent } from "./case.service";
import { assertCollaborator } from "./collaborator-guard";
import { createEntry } from "./finance.service";
import { notify } from "./notification.service";
import { recordTaskEvent } from "./task-event";

/**
 * Acordo vigiado até a última parcela. As parcelas são o dinheiro do cliente (não são receita do escritório):
 * no Financeiro só entram, se a pessoa pedir, os honorários de cada uma. Nada é enviado ao cliente daqui.
 */

async function visibleCase(ctx: TenantContext, caseId: string) {
  assertCan(ctx, "cases:read");
  const c = await db.case.findFirst({ where: { AND: [{ id: caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true, parties: { where: { isOurClient: true, clientId: { not: null } }, select: { clientId: true } } } });
  if (!c) throw new NotFoundError("Processo não encontrado.");
  return c;
}

export async function createSettlement(ctx: TenantContext, raw: unknown) {
  assertCan(ctx, "tasks:write");
  const v = settlementSchema.parse(raw);
  const kase = await visibleCase(ctx, v.caseId);
  const fail = (field: string, message: string) => new ValidationError(message, { [field]: [message] });
  const parcels = v.parcels
    .map((p) => {
      const money = parseMoneyBR(p.amount);
      const cents = money === null ? null : toCents(money);
      if (!cents) throw fail("parcels", "Há parcela com valor inválido. Exemplo: 1.234,56");
      return { dueDate: p.dueDate, cents };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const penaltyBp = v.penaltyPercent ? parsePercentBp(v.penaltyPercent) : null;
  if (v.penaltyPercent && penaltyBp === null) throw fail("penaltyPercent", "Multa inválida: use um percentual entre 0,01 e 100.");
  const feeBp = v.feePercent ? parsePercentBp(v.feePercent) : null;
  if (v.feePercent && feeBp === null) throw fail("feePercent", "Percentual de honorários inválido.");
  if (feeBp !== null) assertCan(ctx, "finance:write");
  const clientIds = kase.parties.map((p) => p.clientId!);
  if (v.clientId && !clientIds.includes(v.clientId)) throw fail("clientId", "Este cliente não é parte do processo.");
  const clientId = v.clientId || clientIds[0] || null;
  await assertCollaborator(ctx, kase.id, v.responsibleId);
  const n = parcels.length;
  const today = todayYmd(ctx.timezone);

  const id = await db.$transaction(async (tx) => {
    // duplo clique (ou duas pessoas) não cadastra o mesmo acordo duas vezes
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`settlement:${kase.id}`}, 0))`;
    const same = await tx.settlement.findMany({ where: { organizationId: ctx.organizationId, caseId: kase.id, canceledAt: null }, select: { installments: { select: { dueDate: true, amountCents: true }, orderBy: { number: "asc" } } } });
    if (same.some((s) => s.installments.length === n && s.installments.every((i, k) => i.amountCents === parcels[k]!.cents && dateToYmd(i.dueDate) === parcels[k]!.dueDate))) {
      throw fail("parcels", "Este processo já tem um acordo com estas mesmas parcelas.");
    }
    const s = await tx.settlement.create({
      data: { organizationId: ctx.organizationId, caseId: kase.id, clientId, responsibleId: v.responsibleId, penaltyBp, penaltyBase: v.penaltyBase, reportDays: v.reportDays ? Number(v.reportDays) : null, notes: v.notes || null, createdById: ctx.userId },
    });
    for (let i = 0; i < n; i++) {
      const p = parcels[i]!;
      const label = `parcela ${i + 1}/${n}`;
      const task = await tx.task.create({
        data: {
          organizationId: ctx.organizationId,
          title: `Acordo: conferir ${label} (${centsBR(p.cents)})`,
          description: "Confirme com o cliente se o valor caiu e dê a baixa no quadro do acordo, dentro do processo.",
          dueDate: ymdToDate(p.dueDate),
          assigneeId: v.responsibleId,
          caseId: kase.id,
          clientId,
          createdById: ctx.userId,
          priority: "HIGH",
        },
        select: { id: true },
      });
      await recordTaskEvent(tx, ctx, task.id, "created", "Tarefa criada pelo acordo do processo");
      await tx.settlementInstallment.create({ data: { organizationId: ctx.organizationId, settlementId: s.id, number: i + 1, dueDate: ymdToDate(p.dueDate), amountCents: p.cents, taskId: task.id } });
      const fee = feeBp === null ? 0n : percentOf(p.cents, feeBp);
      if (fee > 0n) {
        await createEntry(ctx, { kind: "RECEIVABLE", type: "FEE", description: `Honorários do acordo, ${label}: ${kase.title}`.slice(0, 200), amount: fromCents(fee).replace(".", ","), issueDate: today, dueDate: p.dueDate, accountId: "", categoryId: "", costCenterId: "", clientId: clientId ?? "", caseId: kase.id, counterparty: "", notes: `${formatBp(feeBp!)} sobre ${centsBR(p.cents)}.`, installments: "1" }, tx);
      }
    }
    await logCaseEvent(tx, ctx, kase.id, { kind: "TASK_CREATED", title: `Acordo registrado: ${n} ${n === 1 ? "parcela" : "parcelas"}, total ${centsBR(parcels.reduce((t, p) => t + p.cents, 0n))}` });
    await audit({ action: "settlement.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "settlement", resourceId: s.id, metadata: { installments: n, fees: feeBp !== null }, meta: ctx.meta }, tx);
    return s.id;
  });
  return { id };
}

async function loadInstallment(ctx: TenantContext, id: string) {
  const i = await db.settlementInstallment.findFirst({ where: { id, organizationId: ctx.organizationId }, include: { settlement: { select: { id: true, caseId: true, canceledAt: true } } } });
  if (!i) throw new NotFoundError("Parcela não encontrada.");
  await visibleCase(ctx, i.settlement.caseId);
  if (i.settlement.canceledAt) throw new ValidationError("Este acordo foi encerrado.");
  return i;
}

/** Baixa da parcela (ou desfazer, com `paidOn` nulo). Conclui ou reabre a tarefa correspondente. */
export async function setInstallmentPaid(ctx: TenantContext, id: string, paidOn: string | null) {
  assertCan(ctx, "tasks:write");
  const i = await loadInstallment(ctx, id);
  if (paidOn !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > todayYmd(ctx.timezone))) throw new ValidationError("A data do pagamento não pode ser futura.", { paidOn: ["A data do pagamento não pode ser futura."] });
  await db.$transaction(async (tx) => {
    await tx.settlementInstallment.update({
      where: { id: i.id },
      data: paidOn ? { paidOn: ymdToDate(paidOn), paidById: ctx.userId } : { paidOn: null, paidById: null, overdueAlertAt: null, deadlineAlertAt: null },
    });
    if (i.taskId) {
      const done = await tx.task.updateMany({ where: { id: i.taskId, organizationId: ctx.organizationId, deletedAt: null }, data: paidOn ? { status: "DONE", completedAt: new Date() } : { status: "TODO", completedAt: null } });
      if (done.count) await recordTaskEvent(tx, ctx, i.taskId, "status", paidOn ? "Concluída pela baixa da parcela do acordo" : "Reaberta: a baixa da parcela foi desfeita");
    }
    await audit({ action: paidOn ? "settlement.installment_paid" : "settlement.installment_reopen", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "settlement", resourceId: i.settlementId, metadata: { number: i.number }, meta: ctx.meta }, tx);
  });
}

/** Encerra a vigilância (lançado errado, acordo desfeito). As tarefas ainda abertas saem; o Financeiro não é tocado. */
export async function cancelSettlement(ctx: TenantContext, id: string) {
  assertCan(ctx, "tasks:write");
  const s = await db.settlement.findFirst({ where: { id, organizationId: ctx.organizationId }, include: { installments: { select: { taskId: true, paidOn: true } } } });
  if (!s) throw new NotFoundError("Acordo não encontrado.");
  await visibleCase(ctx, s.caseId);
  if (s.canceledAt) return;
  await db.$transaction(async (tx) => {
    await tx.settlement.update({ where: { id }, data: { canceledAt: new Date(), canceledById: ctx.userId } });
    const open = s.installments.filter((i) => !i.paidOn && i.taskId).map((i) => i.taskId!);
    if (open.length) await tx.task.updateMany({ where: { id: { in: open }, organizationId: ctx.organizationId, deletedAt: null, status: { not: "DONE" } }, data: { deletedAt: new Date() } });
    await audit({ action: "settlement.cancel", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "settlement", resourceId: id, meta: ctx.meta }, tx);
  });
}

/** Acordos em vigor do processo, já com a multa calculada e o quadro de fatos para quem for redigir a petição. */
export async function listCaseSettlements(ctx: TenantContext, caseId: string, now = new Date()) {
  const kase = await visibleCase(ctx, caseId);
  const today = todayYmd(ctx.timezone, now);
  const rows = await db.settlement.findMany({ where: { organizationId: ctx.organizationId, caseId, canceledAt: null }, orderBy: { createdAt: "asc" }, include: { installments: { orderBy: { number: "asc" } } } });
  return rows.map((s) => {
    const base = s.penaltyBase as PenaltyBase;
    const parcels = s.installments.map((i) => {
      const p = { id: i.id, number: i.number, dueDate: dateToYmd(i.dueDate), amountCents: i.amountCents, paidOn: i.paidOn ? dateToYmd(i.paidOn) : null };
      return { ...p, state: parcelState(p, today), reportUntil: reportUntil(p.dueDate, s.reportDays) };
    });
    const sum = overdueSummary(parcels, s.penaltyBp, base, today);
    const total = parcels.reduce((t, p) => t + p.amountCents, 0n);
    const n = parcels.length;
    const facts = !sum.late.length
      ? null
      : [
          kase.number ? `Processo nº ${kase.number}` : kase.title,
          `Acordo de ${centsBR(total)} em ${n} ${n === 1 ? "parcela" : "parcelas"}.`,
          ...parcels.map((p) => `Parcela ${p.number}/${n}: ${centsBR(p.amountCents)}, vencimento ${formatYmd(p.dueDate)}: ${p.paidOn ? `paga em ${formatYmd(p.paidOn)}` : p.state === "ATRASADA" ? "sem baixa (em atraso)" : "a vencer"}.`),
          `Em atraso: ${centsBR(sum.overdueCents)}. Saldo não pago: ${centsBR(sum.balanceCents)}.`,
          s.penaltyBp ? `Multa informada: ${formatBp(s.penaltyBp)} ${PENALTY_BASE_LABEL[base]} = ${centsBR(sum.penaltyCents)}.` : "Sem multa informada no cadastro do acordo.",
        ].join("\n");
    return { id: s.id, clientId: s.clientId, penaltyBp: s.penaltyBp, penaltyBase: base, reportDays: s.reportDays, notes: s.notes, parcels, total, ...sum, facts };
  });
}

/**
 * Rotina (junto dos avisos de vencimento): avisa a equipe da parcela vencida sem baixa e, de novo, quando o prazo
 * para informar o atraso está a 2 dias ou menos. Só avisos internos; não depende de resposta do cliente.
 */
export async function runSettlementAlerts(now = new Date()) {
  // margem de 1 dia para qualquer fuso; o "hoje" de cada escritório é conferido abaixo
  const rows = await db.settlementInstallment.findMany({
    where: { paidOn: null, dueDate: { lte: now }, OR: [{ overdueAlertAt: null }, { deadlineAlertAt: null }], settlement: { canceledAt: null, case: { deletedAt: null } } },
    include: { settlement: { include: { organization: { select: { timezone: true } }, case: { select: { title: true, confidential: true, members: { select: { userId: true } } } }, installments: { select: { number: true, dueDate: true, amountCents: true, paidOn: true } } } } },
    orderBy: { dueDate: "asc" },
    take: 2000,
  });
  let alerts = 0;
  for (const i of rows) {
    const s = i.settlement;
    const today = todayYmd(s.organization.timezone, now);
    const due = dateToYmd(i.dueDate);
    if (due >= today) continue;
    const until = reportUntil(due, s.reportDays);
    const urgent = until !== null && diffDays(until, today) <= 2 && !i.deadlineAlertAt;
    if (i.overdueAlertAt && !urgent) continue;

    const members = await db.membership.findMany({ where: { organizationId: s.organizationId, status: "ACTIVE" }, select: { userId: true, role: { select: { permissions: true } } } });
    const admin = (m: (typeof members)[number]) => m.role.permissions.includes("organization:manage");
    const sees = (m: (typeof members)[number]) => admin(m) || (m.role.permissions.includes("cases:read") && (!s.case.confidential || s.case.members.some((x) => x.userId === m.userId)));
    const owner = members.find((m) => m.userId === s.responsibleId && sees(m));
    const to = owner ? [owner] : members.filter(admin);
    if (!to.length) continue;

    const parcels = s.installments.map((p) => ({ number: p.number, dueDate: dateToYmd(p.dueDate), amountCents: p.amountCents, paidOn: p.paidOn ? dateToYmd(p.paidOn) : null }));
    const sum = overdueSummary(parcels, s.penaltyBp, s.penaltyBase as PenaltyBase, today);
    const when = until === null ? "" : until < today ? ` O prazo para informar o atraso terminou em ${formatYmd(until)}.` : ` Informar o atraso até ${formatYmd(until)}.`;
    await db.$transaction(async (tx) => {
      // quem marcar primeiro avisa; execuções simultâneas não repetem
      const claim = await tx.settlementInstallment.updateMany({
        where: { id: i.id, paidOn: null, overdueAlertAt: i.overdueAlertAt, deadlineAlertAt: i.deadlineAlertAt },
        data: { overdueAlertAt: i.overdueAlertAt ?? now, ...(urgent ? { deadlineAlertAt: now } : {}) },
      });
      if (!claim.count) return;
      if (i.taskId) await tx.task.updateMany({ where: { id: i.taskId, organizationId: s.organizationId }, data: { priority: "URGENT" } });
      alerts += await notify(
        to.map((m) => ({
          organizationId: s.organizationId,
          userId: m.userId,
          kind: urgent ? "settlement.deadline" : "settlement.overdue",
          title: `Acordo sem baixa: parcela ${i.number}/${parcels.length} de ${s.case.title}`,
          body: `${centsBR(i.amountCents)} venceu em ${formatYmd(due)}.${sum.penaltyCents ? ` Multa calculada: ${centsBR(sum.penaltyCents)}.` : ""}${when}`,
          link: `/processos/${s.caseId}?aba=valores#acordo`,
          dedupeKey: `settlement:${i.id}:${urgent ? "deadline" : "overdue"}:${m.userId}`,
        })),
        tx,
      );
    });
  }
  return { alerts };
}
