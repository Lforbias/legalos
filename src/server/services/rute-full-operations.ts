import { z } from "zod";
import { db } from "@/lib/db/client";
import { isYmd, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import type { PermissionKey } from "@/lib/permissions/catalog";
import { parseMoneyBR } from "@/lib/validation/money";
import type { TenantContext } from "@/server/context";
import { ENTRY_KINDS, ENTRY_TYPES } from "@/modules/finance/schemas";
import { OPEN_STAGES, ACTIVITY_KINDS } from "@/modules/crm/schemas";
import { CALC_KINDS, type CalcKind } from "@/modules/calculos/schemas";
import type { DeadlineInput } from "@/modules/deadlines/schemas";
import { assertActiveMember, assertCaseVisible, caseVisibility } from "./case.service";
import { cancelEntry, createEntry, getEntry, registerPayment } from "./finance.service";
import { createFeeCharge, createFeeContract } from "./fee-charge.service";
import { issueInvoice } from "./fee-invoice.service";
import { assignNotice, discardNotice, getNotice, linkNoticeCase, markProcessed } from "./notice.service";
import { cancelDeadline, fulfillDeadline, getDeadline, updateDeadline, validateDeadline } from "./deadline.service";
import { createCard, moveCard, updateCard } from "./kanban.service";
import { addLeadActivity, changeLeadStage, convertLead, getLead, markLeadLost } from "./crm.service";
import { generateFromTemplate, getTemplate } from "./template.service";
import { saveCalculation } from "./calculation.service";
import { addContact, archiveClient, getClient } from "./client.service";
import { deleteTask, getTask } from "./task.service";

/**
 * Operações que completam o catálogo da RUTE (financeiro, honorários, intimações, prazos, Kanban, CRM, documentos,
 * cálculos, clientes e tarefas). Cada tipo vira uma proposta `propor_*` e, quando permitido, uma ação direta.
 * Nunca chamam provedor externo na preparação: só identificam o alvo e guardam uma versão para evitar aplicar com contexto antigo.
 * Mensagens a clientes NÃO estão aqui: são só proposta (ver rute-proposal.service, CLIENT_MESSAGE).
 */

const text = (n: number) => z.string().trim().max(n);
const date = z.string().refine(isYmd, "Use AAAA-MM-DD.");
const optionalId = z.uuid().or(z.literal(""));
const money = z.union([z.string().trim().max(20), z.number().positive().max(1e12)]).refine((v) => parseMoneyBR(String(v)) !== null, "Valor inválido. Exemplos: 1500, 1500.50 ou 1.500,50");
const version = { expectedUpdatedAt: z.iso.datetime().optional(), targetTitle: text(200).optional() };
const changed = (id: string) => (v: Record<string, unknown>) => Object.keys(v).some((k) => ![id, "expectedUpdatedAt", "targetTitle"].includes(k) && v[k] !== undefined);

export const FULL_OPERATION_KINDS = {
  FINANCE_ENTRY_CREATE: { label: "Criar lançamento financeiro", risk: "LOW", permission: "finance:write" },
  FINANCE_PAYMENT: { label: "Registrar pagamento (baixa) de lançamento", risk: "HIGH", permission: "finance:write" },
  FINANCE_ENTRY_CANCEL: { label: "Cancelar lançamento financeiro", risk: "HIGH", permission: "finance:manage" },
  FEE_CHARGE_CREATE: { label: "Gerar cobrança de honorários (Pix/boleto)", risk: "HIGH", permission: "finance:write" },
  FEE_INVOICE_ISSUE: { label: "Emitir fatura de honorários", risk: "HIGH", permission: "finance:write" },
  FEE_CONTRACT_CREATE: { label: "Cadastrar contrato de honorários de êxito", risk: "LOW", permission: "finance:write" },
  NOTICE_ASSIGN: { label: "Distribuir intimação", risk: "LOW", permission: "inbox:write" },
  NOTICE_LINK_CASE: { label: "Vincular intimação a processo", risk: "LOW", permission: "inbox:write" },
  NOTICE_PROCESS: { label: "Marcar intimação como tratada", risk: "LOW", permission: "inbox:write" },
  NOTICE_DISCARD: { label: "Descartar intimação", risk: "HIGH", permission: "inbox:write" },
  DEADLINE_VALIDATE: { label: "Validar prazo", risk: "HIGH", permission: "deadlines:validate" },
  DEADLINE_FULFILL: { label: "Marcar prazo como cumprido", risk: "HIGH", permission: "deadlines:write" },
  DEADLINE_CANCEL: { label: "Cancelar prazo", risk: "HIGH", permission: "deadlines:write" },
  DEADLINE_UPDATE: { label: "Atualizar prazo", risk: "HIGH", permission: "deadlines:write" },
  CARD_CREATE: { label: "Criar cartão no Kanban", risk: "LOW", permission: "tasks:write" },
  CARD_MOVE: { label: "Mover cartão no Kanban", risk: "LOW", permission: "tasks:write" },
  CARD_UPDATE: { label: "Atualizar cartão do Kanban", risk: "LOW", permission: "tasks:write" },
  LEAD_STAGE: { label: "Mudar etapa da oportunidade", risk: "LOW", permission: "crm:write" },
  LEAD_LOST: { label: "Marcar oportunidade como perdida", risk: "LOW", permission: "crm:write" },
  LEAD_ACTIVITY: { label: "Registrar contato na oportunidade", risk: "LOW", permission: "crm:write" },
  LEAD_CONVERT: { label: "Converter oportunidade em cliente", risk: "HIGH", permission: "crm:write" },
  DOCUMENT_FROM_TEMPLATE: { label: "Gerar documento a partir de modelo", risk: "LOW", permission: "documents:write" },
  CALCULATION_SAVE: { label: "Salvar cálculo", risk: "LOW", permission: "cases:write" },
  CLIENT_CONTACT_ADD: { label: "Adicionar contato ao cliente", risk: "LOW", permission: "clients:write" },
  CLIENT_ARCHIVE: { label: "Arquivar (excluir) cliente", risk: "HIGH", permission: "clients:delete" },
  TASK_DELETE: { label: "Excluir tarefa", risk: "HIGH", permission: "tasks:write" },
} as const satisfies Record<string, { label: string; risk: "LOW" | "HIGH"; permission: PermissionKey }>;
export type FullOperationKind = keyof typeof FULL_OPERATION_KINDS;
export const isFullOperation = (k: string): k is FullOperationKind => Object.hasOwn(FULL_OPERATION_KINDS, k);

const cardFields = { title: text(200).min(3), description: text(4000), assigneeId: optionalId, dueDate: date.or(z.literal("")), caseId: optionalId, clientId: optionalId };
const deadlineFields = { title: text(200).min(3), kind: text(80), dueDate: date, internalDueDate: date.or(z.literal("")), responsibleId: optionalId, notes: text(2000) };

export const FULL_OPERATION_SCHEMAS = {
  FINANCE_ENTRY_CREATE: z.object({
    kind: z.enum(ENTRY_KINDS), type: z.enum(ENTRY_TYPES).default("FEE"), description: text(200).min(2), amount: money,
    issueDate: date.optional(), dueDate: date, installments: z.coerce.number().int().min(1).max(60).default(1),
    accountId: optionalId.default(""), categoryId: optionalId.default(""), costCenterId: optionalId.default(""), clientId: optionalId.default(""), caseId: optionalId.default(""),
    counterparty: text(160).default(""), notes: text(2000).default(""),
  }),
  FINANCE_PAYMENT: z.object({ entryId: z.uuid(), amount: money, paidOn: date, accountId: z.uuid(), method: text(40).default(""), note: text(500).default(""), ...version }),
  FINANCE_ENTRY_CANCEL: z.object({ entryId: z.uuid(), reason: text(500).min(3), ...version }),
  FEE_CHARGE_CREATE: z.object({ entryId: z.uuid(), billingType: z.enum(["PIX", "BOLETO"]), ...version }),
  FEE_INVOICE_ISSUE: z.object({ clientId: z.uuid(), entryIds: z.array(z.uuid()).min(1).max(100), notes: text(500).default(""), targetTitle: text(200).optional() }),
  FEE_CONTRACT_CREATE: z.object({ clientId: z.uuid(), caseId: optionalId.default(""), title: text(160).min(3), percent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, "Percentual como 30 ou 12.5").optional(), fixedAmount: money.optional(), expectedBase: money.optional(), baseNote: text(300).default(""), notes: text(1000).default("") })
    .refine((v) => v.percent || v.fixedAmount, "Informe o percentual de êxito ou um valor fixo."),
  NOTICE_ASSIGN: z.object({ noticeId: z.uuid(), userId: z.uuid(), ...version }),
  NOTICE_LINK_CASE: z.object({ noticeId: z.uuid(), caseId: optionalId, ...version }),
  NOTICE_PROCESS: z.object({ noticeId: z.uuid(), ...version }),
  NOTICE_DISCARD: z.object({ noticeId: z.uuid(), reason: text(500).min(3), ...version }),
  DEADLINE_VALIDATE: z.object({ deadlineId: z.uuid(), ...version }),
  DEADLINE_FULFILL: z.object({ deadlineId: z.uuid(), ...version }),
  DEADLINE_CANCEL: z.object({ deadlineId: z.uuid(), ...version }),
  DEADLINE_UPDATE: z.object({ deadlineId: z.uuid(), ...version, title: deadlineFields.title.optional(), kind: deadlineFields.kind.optional(), dueDate: deadlineFields.dueDate.optional(), internalDueDate: deadlineFields.internalDueDate.optional(), responsibleId: deadlineFields.responsibleId.optional(), notes: deadlineFields.notes.optional() })
    .refine(changed("deadlineId"), "Informe ao menos um campo para alterar."),
  CARD_CREATE: z.object({ boardId: z.uuid(), columnId: optionalId.default(""), title: cardFields.title, description: cardFields.description.default(""), assigneeId: cardFields.assigneeId.default(""), dueDate: cardFields.dueDate.default(""), caseId: cardFields.caseId.default(""), clientId: cardFields.clientId.default(""), targetTitle: text(200).optional() }),
  CARD_MOVE: z.object({ cardId: z.uuid(), columnId: z.uuid(), columnName: text(100).optional(), ...version }),
  CARD_UPDATE: z.object({ cardId: z.uuid(), ...version, title: cardFields.title.optional(), description: cardFields.description.optional(), assigneeId: cardFields.assigneeId.optional(), dueDate: cardFields.dueDate.optional() })
    .refine(changed("cardId"), "Informe ao menos um campo para alterar."),
  LEAD_STAGE: z.object({ leadId: z.uuid(), stage: z.enum(OPEN_STAGES), ...version }),
  LEAD_LOST: z.object({ leadId: z.uuid(), reason: text(500).min(3), ...version }),
  LEAD_ACTIVITY: z.object({ leadId: z.uuid(), kind: z.enum(ACTIVITY_KINDS).default("NOTE"), body: text(2000).min(2), ...version }),
  LEAD_CONVERT: z.object({ leadId: z.uuid(), document: text(20).default(""), existingClientId: optionalId.default(""), ...version }),
  DOCUMENT_FROM_TEMPLATE: z.object({ templateId: z.uuid(), caseId: optionalId.default(""), clientId: optionalId.default(""), title: text(120).default(""), targetTitle: text(200).optional() })
    .refine((v) => Boolean(v.caseId) !== Boolean(v.clientId), "Informe o processo OU o cliente de destino."),
  CALCULATION_SAVE: z.object({ kind: z.enum(CALC_KINDS), dados: z.record(z.string(), z.unknown()), caseId: optionalId.default("") }),
  CLIENT_CONTACT_ADD: z.object({ clientId: z.uuid(), name: text(120).min(2), role: text(80).default(""), email: text(254).default(""), phone: text(30).default(""), isPrimary: z.boolean().default(false), notes: text(500).default(""), targetTitle: text(200).optional() }),
  CLIENT_ARCHIVE: z.object({ clientId: z.uuid(), ...version }),
  TASK_DELETE: z.object({ taskId: z.uuid(), ...version }),
} satisfies Record<FullOperationKind, z.ZodType>;

/** Campos internos preenchidos pela preparação: não fazem parte do contrato público das ferramentas. */
export const FULL_INTERNAL_FIELDS = ["columnName"];
/** Alvos que não podem ser trocados ao editar uma proposta (troque criando outra). */
export const FULL_TARGET_FIELDS = ["entryId", "entryIds", "noticeId", "deadlineId", "cardId", "boardId", "leadId", "templateId", "columnName"];

const moneyStr = (v: unknown) => parseMoneyBR(String(v)) ?? "";
function checkVersion(p: Record<string, unknown>, at: Date) {
  if (p.expectedUpdatedAt && p.expectedUpdatedAt !== at.toISOString()) throw new ConflictError("O registro foi alterado depois desta proposta. Consulte os dados atuais e crie uma nova proposta.");
}
function stamp(p: Record<string, unknown>, title: string, at?: Date) {
  p.targetTitle = title.slice(0, 200);
  if (at) p.expectedUpdatedAt = at.toISOString();
}

async function visibleCard(ctx: TenantContext, id: string) {
  const c = await db.kanbanCard.findFirst({ where: { id, organizationId: ctx.organizationId, deletedAt: null, board: { archivedAt: null }, OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] }, select: { id: true, title: true, description: true, assigneeId: true, dueDate: true, caseId: true, clientId: true, boardId: true, columnId: true, updatedAt: true } });
  if (!c) throw new NotFoundError("Cartão não encontrado.");
  return c;
}

/** Identifica o alvo, valida o que dá para validar sem gravar e devolve os vínculos (processo/cliente) da proposta. */
export async function prepareFullOperation(ctx: TenantContext, kind: FullOperationKind, p: Record<string, unknown>): Promise<{ caseId?: string | null; clientId?: string | null }> {
  switch (kind) {
    case "FINANCE_ENTRY_CREATE":
    case "CALCULATION_SAVE":
      return { caseId: (p.caseId as string) || null, clientId: (p.clientId as string) || null };
    case "FEE_CONTRACT_CREATE": {
      const c = await getClient(ctx, p.clientId as string);
      p.targetTitle = c.name;
      return { clientId: c.id, caseId: (p.caseId as string) || null };
    }
    case "FINANCE_PAYMENT": case "FINANCE_ENTRY_CANCEL": case "FEE_CHARGE_CREATE": {
      const { entry } = await getEntry(ctx, p.entryId as string);
      if (entry.status === "CANCELED") throw new ConflictError("O lançamento está cancelado.");
      stamp(p, `${entry.description} (vence ${entry.dueDate.toISOString().slice(0, 10)}, R$ ${entry.amount.toString()})`, entry.updatedAt);
      if (kind === "FINANCE_PAYMENT" && !(await db.financeAccount.findFirst({ where: { id: p.accountId as string, organizationId: ctx.organizationId, deletedAt: null, active: true }, select: { id: true } }))) throw new ValidationError("Conta não encontrada ou inativa.");
      return { caseId: entry.caseId, clientId: entry.clientId };
    }
    case "FEE_INVOICE_ISSUE": {
      const c = await getClient(ctx, p.clientId as string);
      p.targetTitle = c.name;
      return { clientId: c.id };
    }
    case "NOTICE_ASSIGN": case "NOTICE_LINK_CASE": case "NOTICE_PROCESS": case "NOTICE_DISCARD": {
      const n = await getNotice(ctx, p.noticeId as string);
      if (n.status === "PROCESSED" || n.status === "DISCARDED") throw new ConflictError("A intimação já foi encerrada. Reabra-a antes.");
      if (kind === "NOTICE_ASSIGN") await assertActiveMember(ctx, p.userId as string);
      if (kind === "NOTICE_LINK_CASE" && p.caseId) await assertCaseVisible(ctx, p.caseId as string);
      if (kind === "NOTICE_DISCARD" && (n.tasks.length || n.deadlines.length)) throw new ConflictError("Há tarefas ou prazos criados a partir desta intimação; marque-a como tratada em vez de descartar.");
      stamp(p, n.title, n.updatedAt);
      return { caseId: kind === "NOTICE_LINK_CASE" ? ((p.caseId as string) || n.caseId) : n.caseId };
    }
    case "DEADLINE_VALIDATE": case "DEADLINE_FULFILL": case "DEADLINE_CANCEL": case "DEADLINE_UPDATE": {
      const d = await getDeadline(ctx, p.deadlineId as string);
      if (d.status === "FULFILLED" || d.status === "CANCELED") throw new ConflictError("O prazo já foi cumprido ou cancelado.");
      if (kind === "DEADLINE_VALIDATE" && d.status !== "DRAFT") throw new ConflictError("Só prazo aguardando validação pode ser validado.");
      if (kind === "DEADLINE_FULFILL" && d.status !== "VALIDATED") throw new ConflictError("Só prazo validado pode ser marcado como cumprido.");
      if (kind === "DEADLINE_UPDATE" && p.responsibleId) await assertActiveMember(ctx, p.responsibleId as string);
      stamp(p, `${d.title} (vence ${d.dueDate.toISOString().slice(0, 10)})`, d.updatedAt);
      return { caseId: d.caseId };
    }
    case "CARD_CREATE": {
      const b = await db.kanbanBoard.findFirst({ where: { id: p.boardId as string, organizationId: ctx.organizationId, archivedAt: null }, select: { name: true } });
      if (!b) throw new NotFoundError("Quadro não encontrado.");
      if (p.assigneeId) await assertActiveMember(ctx, p.assigneeId as string);
      p.targetTitle = b.name;
      return { caseId: (p.caseId as string) || null, clientId: (p.clientId as string) || null };
    }
    case "CARD_MOVE": case "CARD_UPDATE": {
      const c = await visibleCard(ctx, p.cardId as string);
      if (kind === "CARD_MOVE") {
        const col = await db.kanbanColumn.findFirst({ where: { id: p.columnId as string, boardId: c.boardId }, select: { name: true } });
        if (!col) throw new ValidationError("Coluna inválida: escolha uma coluna do mesmo quadro (veja ver_quadro).");
        p.columnName = col.name;
      }
      if (p.assigneeId) await assertActiveMember(ctx, p.assigneeId as string);
      stamp(p, c.title, c.updatedAt);
      return { caseId: c.caseId, clientId: c.clientId };
    }
    case "LEAD_STAGE": case "LEAD_LOST": case "LEAD_ACTIVITY": case "LEAD_CONVERT": {
      const { lead } = await getLead(ctx, p.leadId as string);
      if (lead.stage === "WON" || lead.stage === "LOST") throw new ConflictError("A oportunidade já foi encerrada (ganha ou perdida).");
      stamp(p, lead.name, lead.updatedAt);
      return { clientId: lead.clientId };
    }
    case "DOCUMENT_FROM_TEMPLATE": {
      const t = await getTemplate(ctx, p.templateId as string);
      if (!t.active) throw new ConflictError("O modelo está desativado.");
      p.targetTitle = t.name;
      return { caseId: (p.caseId as string) || null, clientId: (p.clientId as string) || null };
    }
    case "CLIENT_CONTACT_ADD": {
      const c = await getClient(ctx, p.clientId as string);
      p.targetTitle = c.name;
      return { clientId: c.id };
    }
    case "CLIENT_ARCHIVE": {
      const c = await getClient(ctx, p.clientId as string);
      stamp(p, c.name, c.updatedAt);
      return { clientId: c.id };
    }
    case "TASK_DELETE": {
      const t = await getTask(ctx, p.taskId as string);
      stamp(p, t.title, t.updatedAt);
      return { caseId: t.caseId, clientId: t.clientId };
    }
  }
}

export async function executeFullOperation(ctx: TenantContext, kind: FullOperationKind, p: Record<string, unknown>): Promise<{ type: string; id: string }> {
  switch (kind) {
    case "FINANCE_ENTRY_CREATE": {
      const today = todayYmd(ctx.timezone);
      const r = await createEntry(ctx, { kind: p.kind, type: p.type, description: p.description, amount: moneyStr(p.amount), issueDate: (p.issueDate as string) || today, dueDate: p.dueDate, accountId: p.accountId, categoryId: p.categoryId, costCenterId: p.costCenterId, clientId: p.clientId, caseId: p.caseId, counterparty: p.counterparty, notes: p.notes, installments: String(p.installments) });
      return { type: "finance_entry", id: r.id };
    }
    case "FINANCE_PAYMENT": {
      const { entry } = await getEntry(ctx, p.entryId as string); checkVersion(p, entry.updatedAt);
      const r = await registerPayment(ctx, entry.id, { amount: moneyStr(p.amount), paidOn: p.paidOn, accountId: p.accountId, method: p.method ?? "", note: p.note ?? "" });
      return { type: "finance_payment", id: r.id };
    }
    case "FINANCE_ENTRY_CANCEL": {
      const { entry } = await getEntry(ctx, p.entryId as string); checkVersion(p, entry.updatedAt);
      await cancelEntry(ctx, entry.id, p.reason);
      return { type: "finance_entry_canceled", id: entry.id };
    }
    case "FEE_CHARGE_CREATE": {
      const { entry } = await getEntry(ctx, p.entryId as string); checkVersion(p, entry.updatedAt);
      const r = await createFeeCharge(ctx, entry.id, p.billingType as "PIX" | "BOLETO");
      return { type: "fee_charge", id: r.id };
    }
    case "FEE_INVOICE_ISSUE": {
      const r = await issueInvoice(ctx, { clientId: p.clientId as string, entryIds: p.entryIds as string[], notes: p.notes as string });
      return { type: "fee_invoice", id: r.id };
    }
    case "FEE_CONTRACT_CREATE": {
      if (p.caseId) await assertCaseVisible(ctx, p.caseId as string);
      const r = await createFeeContract(ctx, { clientId: p.clientId as string, caseId: (p.caseId as string) || null, title: p.title as string, percent: (p.percent as string) || null, fixedAmount: p.fixedAmount ? moneyStr(p.fixedAmount) : null, expectedBase: p.expectedBase ? moneyStr(p.expectedBase) : null, baseNote: p.baseNote as string, notes: p.notes as string });
      return { type: "fee_contract", id: r.id };
    }
    case "NOTICE_ASSIGN": case "NOTICE_LINK_CASE": case "NOTICE_PROCESS": case "NOTICE_DISCARD": {
      const n = await getNotice(ctx, p.noticeId as string); checkVersion(p, n.updatedAt);
      if (kind === "NOTICE_ASSIGN") await assignNotice(ctx, n.id, { userId: p.userId as string });
      else if (kind === "NOTICE_LINK_CASE") await linkNoticeCase(ctx, n.id, (p.caseId as string) || null);
      else if (kind === "NOTICE_PROCESS") await markProcessed(ctx, n.id);
      else await discardNotice(ctx, n.id, { reason: p.reason as string });
      return { type: "court_notice", id: n.id };
    }
    case "DEADLINE_VALIDATE": case "DEADLINE_FULFILL": case "DEADLINE_CANCEL": case "DEADLINE_UPDATE": {
      const d = await getDeadline(ctx, p.deadlineId as string); checkVersion(p, d.updatedAt);
      if (kind === "DEADLINE_VALIDATE") await validateDeadline(ctx, d.id);
      else if (kind === "DEADLINE_FULFILL") await fulfillDeadline(ctx, d.id);
      else if (kind === "DEADLINE_CANCEL") await cancelDeadline(ctx, d.id);
      else {
        const ymd = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : "");
        const pick = <T,>(k: string, cur: T) => (p[k] !== undefined ? p[k] : cur);
        await updateDeadline(ctx, d.id, {
          caseId: d.caseId, title: pick("title", d.title) as string, kind: pick("kind", d.kind ?? "") as string,
          startDate: ymd(d.startDate), days: d.days ? String(d.days) : "", countType: (d.countType ?? "") as DeadlineInput["countType"],
          dueDate: pick("dueDate", ymd(d.dueDate)) as string, internalDueDate: pick("internalDueDate", ymd(d.internalDueDate)) as string,
          responsibleId: pick("responsibleId", d.responsibleId ?? "") as string, notes: pick("notes", d.notes ?? "") as string, calculationNote: d.calculationNote ?? "",
        });
      }
      return { type: "deadline", id: d.id };
    }
    case "CARD_CREATE": {
      const c = await createCard(ctx, p.boardId as string, { title: p.title as string, description: p.description as string, columnId: p.columnId as string, assigneeId: p.assigneeId as string, dueDate: p.dueDate as string, caseId: p.caseId as string, clientId: p.clientId as string });
      return { type: "kanban_card", id: c.id };
    }
    case "CARD_MOVE": {
      const c = await visibleCard(ctx, p.cardId as string); checkVersion(p, c.updatedAt);
      await moveCard(ctx, c.id, p.columnId as string);
      return { type: "kanban_card", id: c.id };
    }
    case "CARD_UPDATE": {
      const c = await visibleCard(ctx, p.cardId as string); checkVersion(p, c.updatedAt);
      const pick = (k: string, cur: string) => (p[k] !== undefined ? (p[k] as string) : cur);
      await updateCard(ctx, c.id, { title: pick("title", c.title), description: pick("description", c.description ?? ""), assigneeId: pick("assigneeId", c.assigneeId ?? ""), dueDate: pick("dueDate", c.dueDate?.toISOString().slice(0, 10) ?? ""), caseId: c.caseId ?? "", clientId: c.clientId ?? "", columnId: c.columnId });
      return { type: "kanban_card", id: c.id };
    }
    case "LEAD_STAGE": case "LEAD_LOST": case "LEAD_ACTIVITY": case "LEAD_CONVERT": {
      const { lead } = await getLead(ctx, p.leadId as string); checkVersion(p, lead.updatedAt);
      if (kind === "LEAD_STAGE") await changeLeadStage(ctx, lead.id, p.stage as string);
      else if (kind === "LEAD_LOST") await markLeadLost(ctx, lead.id, p.reason as string);
      else if (kind === "LEAD_ACTIVITY") await addLeadActivity(ctx, lead.id, { kind: p.kind as (typeof ACTIVITY_KINDS)[number], body: p.body as string });
      else {
        const r = await convertLead(ctx, lead.id, (p.document as string) ?? "", (p.existingClientId as string) || undefined);
        return { type: "client", id: r.clientId };
      }
      return { type: "lead", id: lead.id };
    }
    case "DOCUMENT_FROM_TEMPLATE": {
      const r = await generateFromTemplate(ctx, p.templateId as string, { caseId: (p.caseId as string) || null, clientId: (p.clientId as string) || null }, (p.title as string) ?? "");
      return { type: "document", id: r.id };
    }
    case "CALCULATION_SAVE": {
      const r = await saveCalculation(ctx, p.kind as CalcKind, p.dados, { caseId: (p.caseId as string) || null });
      return { type: "calculation", id: r.id };
    }
    case "CLIENT_CONTACT_ADD": {
      const c = await addContact(ctx, p.clientId as string, { name: p.name as string, role: p.role as string, email: p.email as string, phone: p.phone as string, isPrimary: p.isPrimary as boolean, notes: p.notes as string });
      return { type: "client_contact", id: c.id };
    }
    case "CLIENT_ARCHIVE": {
      const c = await getClient(ctx, p.clientId as string); checkVersion(p, c.updatedAt);
      await archiveClient(ctx, c.id);
      return { type: "client_archived", id: c.id };
    }
    case "TASK_DELETE": {
      const t = await getTask(ctx, p.taskId as string); checkVersion(p, t.updatedAt);
      await deleteTask(ctx, t.id);
      return { type: "task_deleted", id: t.id };
    }
  }
}
