import { z } from "zod";
import { db } from "@/lib/db/client";
import { dateToYmd, formatYmd } from "@/lib/dates/ymd";
import { formatDateTime } from "@/lib/dates/format";
import { formatMoneyBR } from "@/lib/validation/money";
import { can, type TenantContext } from "@/server/context";
import { taskVisibility } from "./task.service";

/**
 * Porta de saída: o que ainda está solto num processo antes de encerrar. A lista só mostra o que o sistema registra;
 * quem não tem acesso a um assunto vê apenas a quantidade.
 */
export const ORIGINALS = ["NONE", "RETURNED", "STILL_HERE"] as const;
export type Originals = (typeof ORIGINALS)[number];
export const ORIGINALS_LABEL: Record<Originals, string> = {
  NONE: "O escritório não ficou com nenhum original",
  RETURNED: "Todos os originais já foram devolvidos",
  STILL_HERE: "Ainda há original no escritório",
};

export const closingSchema = z.object({
  originals: z.enum(ORIGINALS, "Responda sobre os documentos originais."),
  originalsNote: z.string().trim().max(500, "Máximo de 500 caracteres.").default(""),
  reason: z.string().trim().max(500, "Máximo de 500 caracteres.").default(""),
});
export type ClosingInput = z.infer<typeof closingSchema>;

export type LooseEnd = { key: string; label: string; count: number; items: string[] | null; href: string };

export const isClosing = (from: string, to: string) => !["CLOSED", "ARCHIVED"].includes(from) && ["CLOSED", "ARCHIVED"].includes(to);

/** Uso interno: quem chama já conferiu a permissão e a visibilidade do processo. */
export async function looseEnds(ctx: TenantContext, caseId: string, now = new Date()): Promise<LooseEnd[]> {
  const organizationId = ctx.organizationId;
  const where = { organizationId, caseId };
  const kase = await db.case.findFirstOrThrow({ where: { id: caseId, organizationId }, select: { leadId: true } });
  const [entries, settlements, contracts, fees, feeEntries, deadlines, clocks, tasks, events, pendings, notices] = await Promise.all([
    db.financeEntry.findMany({ where: { ...where, status: { in: ["OPEN", "PARTIAL"] } }, orderBy: { dueDate: "asc" } }),
    db.feeSettlement.findMany({ where: { ...where, transferredOn: null, net: { gt: 0 } } }),
    db.feeContract.findMany({ where: { ...where, status: "ACTIVE", entryId: null } }),
    db.caseFee.findMany({ where: { ...where, deletedAt: null } }),
    db.financeEntry.count({ where: { ...where, kind: "RECEIVABLE", type: "FEE", status: { not: "CANCELED" } } }),
    db.deadline.findMany({ where: { ...where, status: { in: ["DRAFT", "VALIDATED"] } }, orderBy: { dueDate: "asc" } }),
    db.limitationClock.count({ where: { organizationId, closedAt: null, OR: [{ caseId }, ...(kase.leadId ? [{ leadId: kase.leadId }] : [])] } }),
    db.task.findMany({ where: { ...where, deletedAt: null, status: { in: ["TODO", "IN_PROGRESS", "WAITING"] } }, select: { id: true, title: true } }),
    db.agendaEvent.findMany({ where: { ...where, deletedAt: null, startsAt: { gte: now }, status: { notIn: ["DONE", "CANCELED"] } }, orderBy: { startsAt: "asc" } }),
    db.clientPending.findMany({ where: { ...where, status: "OPEN" } }),
    db.courtNotice.findMany({ where: { ...where, deletedAt: null, status: { in: ["NEW", "DISTRIBUTED"] } } }),
  ]);
  const visibleTasks = can(ctx, "tasks:read") && tasks.length
    ? await db.task.findMany({ where: { AND: [{ id: { in: tasks.map((t) => t.id) } }, taskVisibility(ctx)] }, select: { title: true } })
    : [];
  const money = can(ctx, "finance:read");
  const unbilled = [
    ...contracts.map((c) => `Contrato de honorários: ${c.title}`),
    ...(feeEntries ? [] : fees.map((f) => `Honorário registrado no processo: ${f.description}`)),
  ];
  const groups: (LooseEnd | false)[] = [
    { key: "finance", label: "Contas em aberto no financeiro", count: entries.length, href: `/financeiro/honorarios?processo=${caseId}`,
      items: money ? entries.map((e) => `${e.kind === "RECEIVABLE" ? "A receber" : "A pagar"}: ${e.description} (${formatMoneyBR(e.amount.minus(e.paidAmount).toString())}, vence ${formatYmd(dateToYmd(e.dueDate))})`) : null },
    { key: "transfer", label: "Dinheiro do cliente ainda não repassado", count: settlements.length, href: `/financeiro/honorarios?processo=${caseId}`,
      items: money ? settlements.map((s) => `${formatMoneyBR(s.net.toString())}, recebido em ${formatYmd(dateToYmd(s.receivedOn))}`) : null },
    { key: "fee", label: "Honorário combinado sem lançamento", count: unbilled.length, href: `/financeiro/honorarios?processo=${caseId}`, items: money ? unbilled : null },
    { key: "deadlines", label: "Prazos em aberto", count: deadlines.length, href: "/prazos",
      items: can(ctx, "deadlines:read") ? deadlines.map((d) => `${d.title} (${formatYmd(dateToYmd(d.dueDate))})`) : null },
    { key: "limitation", label: "Contagem do prazo para ajuizar ainda ligada", count: clocks, href: `/processos/${caseId}`, items: null },
    { key: "tasks", label: "Tarefas não concluídas", count: tasks.length, href: `/processos/${caseId}?aba=historico`, items: can(ctx, "tasks:read") ? visibleTasks.map((t) => t.title) : null },
    { key: "agenda", label: "Compromissos futuros na agenda", count: events.length, href: "/agenda",
      items: can(ctx, "deadlines:read") ? events.map((e) => `${e.title} (${formatDateTime(e.startsAt, ctx.timezone)})`) : null },
    { key: "pendings", label: "Pendências pedidas ao cliente", count: pendings.length, href: `/processos/${caseId}?aba=portal`, items: can(ctx, "clients:read") ? pendings.map((p) => p.title) : null },
    { key: "notices", label: "Intimações sem tratamento", count: notices.length, href: `/processos/${caseId}?aba=historico`, items: can(ctx, "inbox:read") ? notices.map((n) => n.title) : null },
  ];
  return (groups.filter(Boolean) as LooseEnd[]).filter((g) => g.count > 0);
}

export const looseEndsSummary = (ends: LooseEnd[]) => ends.map((e) => `${e.label.toLowerCase()} (${e.count})`).join("; ");
