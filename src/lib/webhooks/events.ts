/**
 * Catálogo público de eventos de webhook do LegalOS.
 *
 * Cada evento pertence a um grupo cujo prefixo é o primeiro segmento do nome (ex.: `notice.processed` → grupo `notice`).
 * Assinaturas aceitam o nome exato, o curinga do grupo (`notice.*`) ou `*` (todos os eventos).
 *
 * A maior parte dos eventos nasce da trilha de auditoria (`AUDIT_EVENT_MAP`): quando uma ação auditada é gravada com
 * sucesso, o evento público correspondente é enfileirado para os webhooks que o assinaram. Eventos que já eram emitidos
 * diretamente pelos serviços (Chat, `case.created`, `deadline.created`, `notice.created`, `petition.*`) continuam
 * sendo emitidos só por eles — por isso não aparecem no mapa.
 */

export const WEBHOOK_EVENT_GROUPS = {
  chat: "WhatsApp",
  client: "Clientes",
  case: "Processos",
  notice: "Intimações e publicações",
  deadline: "Prazos",
  task: "Tarefas",
  event: "Agenda",
  lead: "CRM (oportunidades)",
  proposal: "Propostas",
  finance: "Financeiro",
  fee: "Honorários e cobranças",
  time: "Horas trabalhadas",
  document: "Documentos",
  kanban: "Kanban",
  calculation: "Cálculos",
  user: "Equipe",
  portal: "Portal do cliente",
  workflow: "Automações",
  meeting: "Reuniões",
  petition: "Petições",
} as const;
export type WebhookEventGroup = keyof typeof WEBHOOK_EVENT_GROUPS;

type Def = { label: string; resource: string; sample?: Record<string, unknown> };

export const WEBHOOK_EVENT_DEFS = {
  // Chat (emitidos diretamente pelo módulo de Chat)
  "chat.message.received": { label: "Mensagem recebida no WhatsApp", resource: "chat_message", sample: { conversationId: "uuid", providerMessageId: "wamid.xxx", type: "text" } },
  "chat.message.sent": { label: "Mensagem enviada no WhatsApp", resource: "chat_message", sample: { conversationId: "uuid", messageId: "uuid" } },
  "chat.message.status": { label: "Recibo de mensagem do WhatsApp", resource: "chat_message", sample: { messageId: "uuid", status: "read" } },
  "chat.conversation.updated": { label: "Atendimento atualizado", resource: "chat_conversation", sample: { conversationId: "uuid", serviceStatus: "CLOSED" } },

  // Clientes
  "client.created": { label: "Cliente cadastrado", resource: "client", sample: { type: "PF" } },
  "client.updated": { label: "Cliente alterado", resource: "client", sample: { fields: ["phone", "address"] } },
  "client.deleted": { label: "Cliente excluído", resource: "client" },
  "client.contact_added": { label: "Contato adicionado ao cliente", resource: "client" },
  "client.contact_updated": { label: "Contato do cliente alterado", resource: "client" },
  "client.contact_removed": { label: "Contato do cliente removido", resource: "client" },

  // Processos
  "case.created": { label: "Processo cadastrado", resource: "case", sample: { caseId: "uuid" } },
  "case.updated": { label: "Processo alterado", resource: "case", sample: { fields: ["court", "value"], statusChanged: false } },
  "case.status_changed": { label: "Situação do processo alterada", resource: "case", sample: { from: "ACTIVE", to: "ARCHIVED" } },
  "case.deleted": { label: "Processo excluído", resource: "case" },
  "case.movement": { label: "Novo andamento do tribunal no processo", resource: "case", sample: { insertedEvents: 3, origin: "court" } },
  "case.member_added": { label: "Pessoa da equipe incluída no processo", resource: "case" },
  "case.member_removed": { label: "Pessoa da equipe retirada do processo", resource: "case" },
  "case.party_added": { label: "Parte incluída no processo", resource: "case" },
  "case.party_removed": { label: "Parte retirada do processo", resource: "case" },
  "case.note_added": { label: "Anotação registrada no processo", resource: "case" },
  "case.note_updated": { label: "Anotação do processo alterada", resource: "case_note" },
  "case.note_deleted": { label: "Anotação do processo excluída", resource: "case_note" },
  "case.linked": { label: "Processo vinculado a outro", resource: "case" },
  "case.unlinked": { label: "Vínculo entre processos desfeito", resource: "case" },
  "case.judicialized": { label: "Caso judicializado (virou processo)", resource: "case" },
  "case.imported": { label: "Processos importados em lote", resource: "case" },
  "case.valuation_set": { label: "Valor estimado do processo definido", resource: "case" },
  "case.fee_added": { label: "Honorário vinculado ao processo", resource: "case" },
  "case.stage_changed": { label: "Fase pré-processual alterada", resource: "case" },
  "case.monitoring_changed": { label: "Monitoramento do tribunal ligado/desligado", resource: "case", sample: { enabled: true } },

  // Intimações e publicações
  "notice.created": { label: "Intimação registrada", resource: "court_notice", sample: { noticeId: "uuid", caseId: "uuid", source: "DJEN" } },
  "notice.assigned": { label: "Intimação atribuída", resource: "court_notice", sample: { to: "uuid" } },
  "notice.processed": { label: "Intimação tratada", resource: "court_notice" },
  "notice.discarded": { label: "Intimação descartada", resource: "court_notice" },
  "notice.reopened": { label: "Intimação reaberta", resource: "court_notice" },
  "notice.linked": { label: "Intimação vinculada a processo", resource: "court_notice", sample: { caseId: "uuid" } },
  "notice.deleted": { label: "Intimação excluída", resource: "court_notice" },
  "notice.note_added": { label: "Nota registrada na intimação", resource: "court_notice" },
  "notice.tagged": { label: "Etiquetas da intimação alteradas", resource: "court_notice" },
  "notice.snoozed": { label: "Intimação adiada", resource: "court_notice" },
  "notice.triaged": { label: "Triagem da intimação concluída", resource: "court_notice" },

  // Prazos
  "deadline.created": { label: "Prazo cadastrado", resource: "deadline", sample: { deadlineId: "uuid", caseId: "uuid", dueDate: "2026-12-20" } },
  "deadline.updated": { label: "Prazo alterado", resource: "deadline", sample: { datesChanged: true } },
  "deadline.validated": { label: "Prazo validado", resource: "deadline", sample: { from: "DRAFT", to: "VALIDATED" } },
  "deadline.fulfilled": { label: "Prazo cumprido", resource: "deadline", sample: { from: "VALIDATED", to: "FULFILLED" } },
  "deadline.canceled": { label: "Prazo cancelado", resource: "deadline", sample: { from: "DRAFT", to: "CANCELED" } },

  // Tarefas
  "task.created": { label: "Tarefa criada", resource: "task" },
  "task.updated": { label: "Tarefa alterada", resource: "task" },
  "task.status_changed": { label: "Situação da tarefa alterada", resource: "task", sample: { from: "TODO", to: "IN_PROGRESS" } },
  "task.completed": { label: "Tarefa concluída", resource: "task", sample: { from: "IN_PROGRESS", to: "DONE" } },
  "task.deleted": { label: "Tarefa excluída", resource: "task" },
  "task.commented": { label: "Comentário em tarefa", resource: "task", sample: { mentionedCount: 1 } },
  "task.attachment_added": { label: "Anexo incluído em tarefa", resource: "task" },
  "task.collaborator_added": { label: "Colaborador incluído em atividade", resource: "task" },

  // Agenda
  "event.created": { label: "Compromisso criado na agenda", resource: "agenda_event" },
  "event.updated": { label: "Compromisso alterado", resource: "agenda_event" },
  "event.status_changed": { label: "Situação do compromisso alterada", resource: "agenda_event", sample: { from: "TODO", to: "DONE" } },
  "event.deleted": { label: "Compromisso excluído", resource: "agenda_event" },

  // CRM
  "lead.created": { label: "Oportunidade criada", resource: "lead" },
  "lead.updated": { label: "Oportunidade alterada", resource: "lead" },
  "lead.stage_changed": { label: "Oportunidade mudou de etapa", resource: "lead", sample: { from: "NEW", to: "MEETING" } },
  "lead.won": { label: "Oportunidade ganha (virou cliente)", resource: "lead", sample: { clientId: "uuid", caseId: "uuid" } },
  "lead.lost": { label: "Oportunidade perdida", resource: "lead" },
  "lead.reopened": { label: "Oportunidade reaberta", resource: "lead" },
  "lead.deleted": { label: "Oportunidade excluída", resource: "lead" },

  // Propostas
  "proposal.created": { label: "Proposta criada", resource: "proposal" },
  "proposal.updated": { label: "Proposta alterada", resource: "proposal" },
  "proposal.sent": { label: "Proposta enviada", resource: "proposal" },
  "proposal.accepted": { label: "Proposta aceita", resource: "proposal" },
  "proposal.rejected": { label: "Proposta recusada", resource: "proposal" },

  // Financeiro
  "finance.entry.created": { label: "Lançamento financeiro criado", resource: "finance_entry", sample: { kind: "RECEIVABLE", installments: 1, total: 1500 } },
  "finance.entry.updated": { label: "Lançamento financeiro alterado", resource: "finance_entry" },
  "finance.entry.canceled": { label: "Lançamento financeiro cancelado", resource: "finance_entry" },
  "finance.payment.received": { label: "Pagamento registrado", resource: "finance_payment", sample: { entryId: "uuid", amount: 1500 } },
  "finance.payment.reversed": { label: "Pagamento estornado", resource: "finance_payment" },
  "finance.statement.imported": { label: "Extrato bancário importado", resource: "bank_statement" },
  "finance.statement.reconciled": { label: "Extrato bancário conciliado", resource: "bank_statement" },

  // Honorários
  "fee.contract.created": { label: "Contrato de honorários criado", resource: "fee_contract" },
  "fee.contract.canceled": { label: "Contrato de honorários cancelado", resource: "fee_contract" },
  "fee.charge.created": { label: "Cobrança emitida", resource: "fee_charge" },
  "fee.charge.paid": { label: "Cobrança paga", resource: "finance_entry", sample: { chargeId: "uuid", amount: 1500 } },
  "fee.charge.canceled": { label: "Cobrança cancelada", resource: "fee_charge" },
  "fee.charge.refunded": { label: "Cobrança estornada", resource: "fee_charge" },
  "fee.invoice.issued": { label: "Nota/fatura emitida", resource: "invoice", sample: { number: "2026-0042", total: 3200, entries: 2 } },
  "fee.invoice.canceled": { label: "Nota/fatura cancelada", resource: "invoice" },

  // Horas
  "time.logged": { label: "Horas lançadas", resource: "time_entry", sample: { minutes: 90 } },
  "time.deleted": { label: "Lançamento de horas excluído", resource: "time_entry" },

  // Documentos
  "document.uploaded": { label: "Documento enviado", resource: "document", sample: { size: 52311, mime: "application/pdf" } },
  "document.generated": { label: "Documento gerado por modelo", resource: "document", sample: { size: 18234, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } },
  "document.updated": { label: "Documento alterado", resource: "document" },
  "document.version_added": { label: "Nova versão de documento", resource: "document" },
  "document.deleted": { label: "Documento excluído", resource: "document" },
  "document.review_requested": { label: "Revisão de documento solicitada", resource: "document" },
  "document.reviewed": { label: "Revisão de documento decidida", resource: "document" },

  // Kanban
  "kanban.card.created": { label: "Cartão criado no Kanban", resource: "kanban_card" },
  "kanban.card.moved": { label: "Cartão movido de coluna", resource: "kanban_card", sample: { boardId: "uuid", fromColumnId: "uuid", toColumnId: "uuid", done: false } },
  "kanban.card.deleted": { label: "Cartão excluído do Kanban", resource: "kanban_card" },

  // Cálculos
  "calculation.saved": { label: "Cálculo salvo", resource: "calculation", sample: { kind: "CIVEL", caseId: "uuid" } },
  "calculation.exported": { label: "Cálculo exportado", resource: "calculation" },
  "calculation.deleted": { label: "Cálculo excluído", resource: "calculation" },

  // Equipe
  "user.invited": { label: "Pessoa convidada para o escritório", resource: "invitation" },
  "user.joined": { label: "Pessoa entrou no escritório", resource: "membership" },
  "user.role_changed": { label: "Perfil de acesso alterado", resource: "membership" },
  "user.suspended": { label: "Acesso suspenso", resource: "membership" },
  "user.reactivated": { label: "Acesso reativado", resource: "membership" },
  "user.removed": { label: "Pessoa removida do escritório", resource: "membership" },

  // Portal do cliente
  "portal.invited": { label: "Cliente convidado ao portal", resource: "portal_user" },
  "portal.message_replied": { label: "Mensagem respondida no portal", resource: "portal_message" },
  "portal.request_created": { label: "Pendência criada para o cliente", resource: "portal_pending" },
  "portal.request_completed": { label: "Cliente concluiu uma pendência", resource: "portal_pending" },
  "portal.update_published": { label: "Atualização publicada para o cliente", resource: "client_update" },

  // Automações
  "workflow.task_created": { label: "Automação criou uma tarefa", resource: "task" },
  "workflow.package_run": { label: "Pacote de automação executado", resource: "workflow_package" },

  // Reuniões
  "meeting.created": { label: "Reunião criada", resource: "cowork_meeting" },
  "meeting.minutes_saved": { label: "Ata de reunião registrada", resource: "cowork_meeting" },

  // Petições (módulo judicial; só aparece quando disponível)
  "petition.submitted": { label: "Petição protocolada", resource: "petition", sample: { petitionId: "uuid", caseId: "uuid", protocol: "123456" } },
  "petition.failed": { label: "Falha no protocolo de petição", resource: "petition", sample: { petitionId: "uuid", caseId: "uuid", reason: "..." } },
} as const satisfies Record<string, Def>;

export type WebhookEvent = keyof typeof WEBHOOK_EVENT_DEFS;
export const WEBHOOK_EVENT_LIST = Object.keys(WEBHOOK_EVENT_DEFS) as WebhookEvent[];
/** Nome → rótulo em português. */
export const WEBHOOK_EVENTS = Object.fromEntries(WEBHOOK_EVENT_LIST.map((k) => [k, WEBHOOK_EVENT_DEFS[k].label])) as Record<WebhookEvent, string>;

export const WILDCARD_ALL = "*";
export const eventGroupOf = (type: string) => type.split(".")[0] ?? "";
export const isWebhookEvent = (s: string): s is WebhookEvent => Object.hasOwn(WEBHOOK_EVENT_DEFS, s);

/** Assinatura válida: `*`, `grupo.*` de um grupo conhecido ou o nome exato de um evento do catálogo. */
export function isValidSubscription(s: string): boolean {
  if (s === WILDCARD_ALL) return true;
  if (s.endsWith(".*")) return Object.hasOwn(WEBHOOK_EVENT_GROUPS, s.slice(0, -2));
  return isWebhookEvent(s);
}

/** A assinatura cobre o evento? Suporta `*` e `prefixo.*` (qualquer profundidade abaixo do prefixo). */
export function subscriptionMatches(sub: string, type: string): boolean {
  if (sub === WILDCARD_ALL || sub === type) return true;
  return sub.endsWith(".*") && type.startsWith(sub.slice(0, -1));
}
export const endpointWants = (events: readonly string[], type: string) => events.some((s) => subscriptionMatches(s, type));

/** Rótulo de uma assinatura (inclusive curingas), para listas na interface. */
export function subscriptionLabel(s: string): string {
  if (s === WILDCARD_ALL) return "Todos os eventos";
  if (s.endsWith(".*")) {
    const g = WEBHOOK_EVENT_GROUPS[s.slice(0, -2) as WebhookEventGroup];
    return g ? `Todos de ${g}` : s;
  }
  return isWebhookEvent(s) ? WEBHOOK_EVENTS[s] : s;
}

// ---------------------------------------------------------------------------
// Ações auditadas → eventos públicos
// ---------------------------------------------------------------------------

type Meta = Record<string, unknown>;
type Mapper = WebhookEvent | ((m: Meta) => WebhookEvent | WebhookEvent[] | null);

const statusTo = (m: Meta) => (typeof m.to === "string" ? m.to : null);
const taskStatus = (m: Meta): WebhookEvent[] => (statusTo(m) === "DONE" && m.from !== "DONE" ? ["task.status_changed", "task.completed"] : ["task.status_changed"]);
const positive = (v: unknown) => typeof v === "number" && v > 0;

export const AUDIT_EVENT_MAP: Record<string, Mapper> = {
  // Clientes
  "client.create": "client.created",
  "client.update": "client.updated",
  "client.delete": "client.deleted",
  "client.contact_add": "client.contact_added",
  "client.contact_update": "client.contact_updated",
  "client.contact_delete": "client.contact_removed",

  // Processos (case.create já emite case.created diretamente)
  "case.update": (m) => (m.statusChanged === true ? ["case.updated", "case.status_changed"] : "case.updated"),
  "case.status_change": "case.status_changed",
  "case.delete": "case.deleted",
  "case.member_add": "case.member_added",
  "case.member_remove": "case.member_removed",
  "case.party_add": "case.party_added",
  "case.party_remove": "case.party_removed",
  "case.note_add": "case.note_added",
  "case_note.create": "case.note_added",
  "case_note.update": "case.note_updated",
  "case_note.delete": "case.note_deleted",
  "case.link_add": "case.linked",
  "case.link_remove": "case.unlinked",
  "case.judicialize": "case.judicialized",
  "case.import_batch": "case.imported",
  "case.valuation_set": "case.valuation_set",
  "case.fee_add": "case.fee_added",
  "case.pre_stage_change": "case.stage_changed",
  "case.court_monitoring_on": "case.monitoring_changed",
  "case.court_monitoring_off": "case.monitoring_changed",
  "court.sync_ingest": (m) => (positive(m.insertedEvents) ? "case.movement" : null),
  "datajud.sync": (m) => (positive(m.imported) ? "case.movement" : null),

  // Intimações (notice.create já emite notice.created diretamente)
  "notice.assign": "notice.assigned",
  "notice.assign_team": "notice.assigned",
  "notice.bulk.assign_user": "notice.assigned",
  "notice.bulk.assign_team": "notice.assigned",
  "notice.process": "notice.processed",
  "notice.bulk.process": "notice.processed",
  "central.notice.process": "notice.processed",
  "notice.discard": "notice.discarded",
  "notice.triage_discard": "notice.discarded",
  "central.notice.discard": "notice.discarded",
  "notice.reopen": "notice.reopened",
  "central.notice.reopen": "notice.reopened",
  "notice.link_case": "notice.linked",
  "public_djen.link_case": "notice.linked",
  "notice.delete": "notice.deleted",
  "notice.note_add": "notice.note_added",
  "notice.note.create": "notice.note_added",
  "notice.tags": "notice.tagged",
  "notice.bulk.add_tags": "notice.tagged",
  "notice.snooze": "notice.snoozed",
  "notice.bulk.snooze": "notice.snoozed",
  "notice.triage_validate": "notice.triaged",

  // Prazos (deadline.create já emite deadline.created diretamente)
  "deadline.update": "deadline.updated",
  "deadline.validate": "deadline.validated",
  "deadline.fulfill": "deadline.fulfilled",
  "deadline.cancel": "deadline.canceled",

  // Tarefas
  "task.create": "task.created",
  "task.update": "task.updated",
  "task.status": taskStatus,
  "task.stage": (m) => (m.from !== m.to ? taskStatus(m) : null),
  "task.delete": "task.deleted",
  "task.comment": "task.commented",
  "task.attachment.add": "task.attachment_added",
  "activity.collaborator_add": "task.collaborator_added",

  // Agenda
  "agenda.create": "event.created",
  "agenda.update": "event.updated",
  "agenda.status": (m) => (m.from !== m.to ? "event.status_changed" : null),
  "agenda.delete": "event.deleted",

  // CRM
  "lead.create": "lead.created",
  "lead.update": "lead.updated",
  "lead.stage": "lead.stage_changed",
  "lead.convert": "lead.won",
  "lead.lost": "lead.lost",
  "lead.reopen": "lead.reopened",
  "lead.delete": "lead.deleted",
  "proposal.create": "proposal.created",
  "proposal.update": "proposal.updated",
  "proposal.sent": "proposal.sent",
  "proposal.accepted": "proposal.accepted",
  "proposal.rejected": "proposal.rejected",

  // Financeiro
  "finance.entry_create": "finance.entry.created",
  "finance.entry_update": "finance.entry.updated",
  "finance.entry_cancel": "finance.entry.canceled",
  "finance.payment_register": "finance.payment.received",
  "finance.payment_reverse": "finance.payment.reversed",
  "finance.bank_statement_import": "finance.statement.imported",
  "finance.bank_statement_reconcile": "finance.statement.reconciled",
  "finance.fee_contract_create": "fee.contract.created",
  "finance.fee_contract_cancel": "fee.contract.canceled",
  "finance.fee_charge_create": "fee.charge.created",
  "finance.fee_charge_paid": "fee.charge.paid",
  "finance.fee_charge_cancel": "fee.charge.canceled",
  "finance.fee_charge_refunded": "fee.charge.refunded",
  "finance.invoice_issue": "fee.invoice.issued",
  "finance.invoice_cancel": "fee.invoice.canceled",
  "time.create": "time.logged",
  "time.delete": "time.deleted",

  // Documentos
  "document.upload": "document.uploaded",
  "document.generate": "document.generated",
  "document.update": "document.updated",
  "document.version": "document.version_added",
  "document.delete": "document.deleted",
  "document.review.request": "document.review_requested",
  "document.review.decide": "document.reviewed",

  // Kanban (o movimento é emitido diretamente por moveCard, que não passa pela auditoria)
  "kanban.card_create": "kanban.card.created",
  "kanban.card_delete": "kanban.card.deleted",

  // Cálculos
  "calculation.save": "calculation.saved",
  "calculation.export": "calculation.exported",
  "calculation.delete": "calculation.deleted",

  // Equipe
  "invitation.create": "user.invited",
  "invitation.accept": "user.joined",
  "member.role_change": "user.role_changed",
  "member.suspend": "user.suspended",
  "member.reactivate": "user.reactivated",
  "member.remove": "user.removed",

  // Portal
  "portal.invite": "portal.invited",
  "portal.message_reply": "portal.message_replied",
  "portal.pending_create": "portal.request_created",
  "portal.pending_client_done": "portal.request_completed",
  "portal.update_approve": "portal.update_published",

  // Automações e reuniões
  "workflow.task_created": "workflow.task_created",
  "workflow_package.run": "workflow.package_run",
  "cowork.meeting.create": "meeting.created",
  "cowork.meeting.minutes": "meeting.minutes_saved",
};

/** Eventos públicos derivados de uma ação auditada (vazio se a ação não é publicada). */
export function eventsForAudit(action: string, metadata: Meta | undefined): WebhookEvent[] {
  if (!Object.hasOwn(AUDIT_EVENT_MAP, action)) return [];
  const m = AUDIT_EVENT_MAP[action]!;
  const r = typeof m === "function" ? m(metadata ?? {}) : m;
  return r === null ? [] : Array.isArray(r) ? r : [r];
}

// ---------------------------------------------------------------------------
// Carga segura
// ---------------------------------------------------------------------------

/** Chaves que nunca saem do LegalOS, mesmo se algum serviço as colocar na auditoria. */
const BLOCKED_KEY = /pass|senha|secret|segredo|token|apikey|api_key|credential|otp|cpf|cnpj|document$|^doc$|rg$|email|phone|telefone|whatsapp|address|endere|content|conteudo|text|body|html|description|descri|note|nota|comment|message|mensagem|reason|motivo|name$|nome|title|titulo|file|path|url|ip$|useragent|cookie|key$/i;
const MAX_STR = 120;

/** Mascara CPF, CNPJ e e-mail que estejam embutidos em textos curtos. */
function maskText(s: string): string {
  return s
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, "[CNPJ]")
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, "[CPF]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[E-MAIL]")
    .slice(0, MAX_STR);
}

function safeValue(v: unknown, depth: number): unknown {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return maskText(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => safeValue(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === "object" && depth < 2) return safeMetadata(v as Meta, depth + 1);
  return undefined;
}

/**
 * Filtra os metadados da auditoria para a carga pública: descarta chaves sensíveis (senhas, tokens, CPF/CNPJ,
 * contatos, textos livres, nomes de arquivo), mascara documentos e e-mails remanescentes e corta textos longos.
 */
export function safeMetadata(meta: Meta | undefined, depth = 0): Meta {
  const out: Meta = {};
  if (!meta) return out;
  for (const [k, v] of Object.entries(meta)) {
    if (BLOCKED_KEY.test(k) && !/Id$/.test(k)) continue;
    const s = safeValue(v, depth);
    if (s !== undefined) out[k] = s;
  }
  return out;
}

export type WebhookEnvelope = {
  id: string;
  type: string;
  /** Mantido por compatibilidade com receptores antigos; igual a occurredAt. */
  createdAt: string;
  occurredAt: string;
  organizationId: string;
  actor: { userId: string | null };
  resource: { type: string; id: string | null };
  data: Meta;
};

/** Exemplo de carga para a documentação do catálogo. */
export function samplePayload(type: WebhookEvent): WebhookEnvelope {
  const def: Def = WEBHOOK_EVENT_DEFS[type];
  const at = "2026-12-10T14:30:00.000Z";
  return {
    id: "6f1c2d3e-0000-4000-8000-000000000000",
    type,
    createdAt: at,
    occurredAt: at,
    organizationId: "uuid-do-escritorio",
    actor: { userId: "uuid-de-quem-fez" },
    resource: { type: def.resource, id: "uuid-do-registro" },
    data: def.sample ?? {},
  };
}

export type WebhookCatalogGroup = { key: WebhookEventGroup; label: string; wildcard: string; events: { type: WebhookEvent; label: string }[] };

/** Catálogo agrupado por área, opcionalmente filtrado (ex.: retirar eventos de módulos indisponíveis). */
export function webhookCatalog(include: (type: WebhookEvent) => boolean = () => true): WebhookCatalogGroup[] {
  return (Object.keys(WEBHOOK_EVENT_GROUPS) as WebhookEventGroup[])
    .map((key) => ({
      key,
      label: WEBHOOK_EVENT_GROUPS[key],
      wildcard: `${key}.*`,
      events: WEBHOOK_EVENT_LIST.filter((t) => eventGroupOf(t) === key && include(t)).map((t) => ({ type: t, label: WEBHOOK_EVENTS[t] })),
    }))
    .filter((g) => g.events.length > 0);
}
