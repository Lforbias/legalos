import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { dateToYmd, formatYmd, isYmd } from "@/lib/dates/ymd";
import { ValidationError } from "@/lib/permissions/check";
import type { CsvCell } from "@/lib/reports/csv";
import { todayYmd } from "@/lib/dates/ymd";
import { CASE_AREAS, CASE_NATURES, CASE_STATUS_LABEL, CASE_STATUSES } from "@/modules/cases/schemas";
import { CLIENT_STATUS_LABEL, CLIENT_STATUSES, CLIENT_TYPES } from "@/modules/clients/schemas";
import { ENTRY_STATUS_LABEL, ENTRY_TYPE_LABEL } from "@/modules/finance/schemas";
import { TASK_PRIORITY_LABEL, TASK_STATUS_LABEL } from "@/modules/tasks/schemas";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { caseListWhere, caseVisibility, hiddenCaseIds } from "./case.service";
import { listWhere } from "./client.service";
import { chargeFilter } from "@/lib/finance/charge-status";
import { chargeFilterWhere, chargeLabels } from "./fee-charge-status.service";
import { entryWhere } from "./finance.service";

/**
 * 2.0-F6: exportação geral das listas (clientes, processos, tarefas, lançamentos) para Excel ou CSV.
 * Cada exportação exige a permissão de leitura do módulo, respeita processos confidenciais e é registrada na auditoria
 * (sem o conteúdo). Limite de 5.000 linhas por arquivo; se passar, o arquivo avisa que foi cortado.
 */

export const EXPORT_KINDS = {
  clientes: { label: "Clientes", permission: "clients:read" },
  processos: { label: "Processos", permission: "cases:read" },
  tarefas: { label: "Tarefas", permission: "tasks:read" },
  lancamentos: { label: "Lançamentos financeiros", permission: "finance:read" },
} as const;
export type ExportKind = keyof typeof EXPORT_KINDS;
export const EXPORT_KIND_LIST = Object.keys(EXPORT_KINDS) as ExportKind[];
export const isExportKind = (v: string | null): v is ExportKind => !!v && v in EXPORT_KINDS;
export const availableExports = (ctx: TenantContext) => EXPORT_KIND_LIST.filter((k) => can(ctx, EXPORT_KINDS[k].permission));

const LIMIT = 5000;
const ymd = (d: Date | null | undefined) => (d ? formatYmd(dateToYmd(d)) : "");
const money = (v: { toString(): string } | null | undefined) => (v == null ? null : Number(v.toString()));
const dt = (d: Date | null | undefined, tz: string) => (d ? new Intl.DateTimeFormat("pt-BR", { timeZone: tz, dateStyle: "short" }).format(d) : "");

export type ExportTable = { headers: string[]; rows: CsvCell[][]; truncated: boolean };

const UUID_RE = /^[0-9a-f-]{36}$/i;
const pick = <T extends string>(list: readonly T[], v: string | null) => list.find((x) => x === v);

/** Os mesmos parâmetros da URL das telas de Clientes, Processos e Lançamentos. Sem nenhum: exporta tudo. */
async function filteredWhere(ctx: TenantContext, kind: ExportKind, sp: URLSearchParams) {
  const get = (k: string) => sp.get(k) || undefined;
  const id = (k: string) => (UUID_RE.test(sp.get(k) ?? "") ? sp.get(k)! : undefined);
  const day = (k: string) => (isYmd(sp.get(k) ?? "") ? sp.get(k)! : undefined);
  if (![...sp.keys()].some((k) => k !== "tipo" && k !== "formato")) return {};
  if (kind === "clientes") return { client: listWhere(ctx, { q: get("q"), status: pick(CLIENT_STATUSES, sp.get("status")), type: pick(CLIENT_TYPES, sp.get("classe")), tag: get("etiqueta") }) };
  if (kind === "processos") {
    return {
      case: await caseListWhere(ctx, {
        q: get("q"), status: pick(CASE_STATUSES, sp.get("status")), area: pick(CASE_AREAS, sp.get("area")), nature: pick(CASE_NATURES, sp.get("natureza")),
        departmentId: id("departamento"), responsibleId: sp.get("responsavel") === "nenhum" ? "nenhum" : id("responsavel"), memberId: id("membro"), idleDays: Math.min(365, Number.parseInt(sp.get("parados") ?? "", 10) || 0) || undefined,
        acervo: sp.get("acervo") === "1" ? "only" : sp.get("acervo") === "todos" ? "all" : undefined,
        movedFrom: day("movde"), movedTo: day("movate"), stillFrom: day("semde"), stillTo: day("semate"),
      }),
    };
  }
  if (kind === "lancamentos") {
    const side = sp.get("classe");
    const charge = await chargeFilterWhere(ctx, chargeFilter(sp.get("cobranca") ?? undefined));
    const entry = entryWhere(ctx, { kind: side === "receber" ? "RECEIVABLE" : side === "pagar" ? "PAYABLE" : undefined, status: sp.get("status") ?? "aberto", q: get("q"), from: day("de"), to: day("ate"), clientId: id("cliente"), caseId: id("processo"), categoryId: id("categoria") });
    return { entry: charge ? { AND: [entry, charge] } : entry };
  }
  return {};
}

export async function exportList(ctx: TenantContext, kind: ExportKind, sp = new URLSearchParams()): Promise<ExportTable> {
  const def = EXPORT_KINDS[kind];
  if (!def) throw new ValidationError("Exportação desconhecida.");
  assertCan(ctx, def.permission);
  const org = ctx.organizationId;
  let headers: string[] = [];
  let rows: CsvCell[][] = [];
  const f = await filteredWhere(ctx, kind, sp);
  if (kind === "clientes") {
    const r = await db.client.findMany({ where: f.client ?? { organizationId: org, deletedAt: null }, orderBy: { name: "asc" }, take: LIMIT + 1 });
    headers = ["Nome", "Tipo", "Situação", "Documento", "E-mail", "Telefone", "Nascimento", "Cidade", "UF", "Etiquetas", "Cadastrado em"];
    rows = r.slice(0, LIMIT).map((c) => [c.name, c.type === "PERSON" ? "Pessoa física" : "Pessoa jurídica", CLIENT_STATUS_LABEL[c.status], c.document, c.email, c.phone, ymd(c.birthDate), c.addressCity, c.addressState, c.tags.join(", "), dt(c.createdAt, ctx.timezone)]);
    return { headers, rows, truncated: r.length > LIMIT };
  }
  if (kind === "processos") {
    const r = await db.case.findMany({
      where: f.case ?? { AND: [{ organizationId: org, deletedAt: null }, caseVisibility(ctx)] },
      orderBy: { createdAt: "desc" },
      take: LIMIT + 1,
      select: { title: true, number: true, legacyNumber: true, area: true, court: true, courtUnit: true, courtState: true, subject: true, status: true, phase: true, claimValue: true, distributedAt: true, createdAt: true, parties: { where: { isOurClient: true }, select: { name: true }, take: 5 }, members: { where: { role: "RESPONSIBLE" }, select: { user: { select: { name: true } } }, take: 1 } },
    });
    headers = ["Título", "Número", "Cliente(s)", "Responsável", "Área", "Tribunal", "Unidade", "UF", "Assunto", "Situação", "Fase", "Valor da causa", "Distribuído em", "Cadastrado em"];
    rows = r.slice(0, LIMIT).map((c) => [c.title, c.number ?? c.legacyNumber, c.parties.map((p) => p.name).join("; "), c.members[0]?.user.name ?? "", c.area, c.court, c.courtUnit, c.courtState, c.subject, CASE_STATUS_LABEL[c.status], c.phase, money(c.claimValue), ymd(c.distributedAt), dt(c.createdAt, ctx.timezone)]);
    return { headers, rows, truncated: r.length > LIMIT };
  }
  if (kind === "tarefas") {
    const r = await db.task.findMany({
      where: { organizationId: org, deletedAt: null, OR: [{ caseId: null }, { case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } }] },
      orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
      take: LIMIT + 1,
      select: { title: true, status: true, priority: true, dueDate: true, completedAt: true, createdAt: true, case: { select: { title: true } }, client: { select: { name: true } } },
    });
    headers = ["Tarefa", "Situação", "Prioridade", "Vencimento", "Concluída em", "Processo", "Cliente", "Criada em"];
    rows = r.slice(0, LIMIT).map((t) => [t.title, TASK_STATUS_LABEL[t.status], TASK_PRIORITY_LABEL[t.priority], ymd(t.dueDate), dt(t.completedAt, ctx.timezone), t.case?.title ?? "", t.client?.name ?? "", dt(t.createdAt, ctx.timezone)]);
    return { headers, rows, truncated: r.length > LIMIT };
  }
  // mesma regra de sigilo da tela
  const hidden = await hiddenCaseIds(ctx);
  const visible: Prisma.FinanceEntryWhereInput = hidden.length ? { OR: [{ caseId: null }, { caseId: { notIn: hidden } }] } : {};
  const r = await db.financeEntry.findMany({
    where: f.entry ? { AND: [f.entry, visible] } : { organizationId: org, canceledAt: null, ...visible },
    orderBy: { dueDate: "desc" },
    take: LIMIT + 1,
  });
  const clientIds = [...new Set(r.map((e) => e.clientId).filter((x): x is string => !!x))];
  const clients = new Map((await db.client.findMany({ where: { id: { in: clientIds }, organizationId: org }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
  const today = todayYmd(ctx.timezone);
  // como na tela: o que está em aberto (ou parcial) com vencimento passado aparece como vencido
  const entryStatus = (e: (typeof r)[number]) => ((e.status === "OPEN" || e.status === "PARTIAL") && dateToYmd(e.dueDate) < today ? "Vencido" : ENTRY_STATUS_LABEL[e.status]);
  const charges = await chargeLabels(ctx, r.slice(0, LIMIT)); // mesmo selo da tela
  headers = ["Descrição", "Tipo", "Natureza", "Situação", "Valor", "Pago", "Saldo", "Emissão", "Vencimento", "Cliente", "Parcela", "Cobrança"];
  rows = r.slice(0, LIMIT).map((e) => [e.description, ENTRY_TYPE_LABEL[e.type], e.kind === "RECEIVABLE" ? "A receber" : "A pagar", entryStatus(e), money(e.amount), money(e.paidAmount), Math.round(((money(e.amount) ?? 0) - (money(e.paidAmount) ?? 0)) * 100) / 100, ymd(e.issueDate), ymd(e.dueDate), e.clientId ? (clients.get(e.clientId) ?? "") : e.counterparty ?? "", e.installmentNo ? `${e.installmentNo}/${e.installmentTotal ?? "?"}` : "", charges[e.id] ?? ""]);
  return { headers, rows, truncated: r.length > LIMIT };
}

export async function recordExport(ctx: TenantContext, kind: string, rows: number, format: string) {
  await audit({ action: "export.list", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "export", metadata: { kind, rows, format }, meta: ctx.meta });
}
