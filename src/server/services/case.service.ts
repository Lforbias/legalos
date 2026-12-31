import { zonedToUtc } from "@/lib/dates/zoned";
import type { Prisma } from "@prisma/client";
import { emitWebhookEvent } from "./webhook.service";
import { db, type Tx } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { formatCnj, onlyDigits } from "@/lib/validation/br-documents";
import {
  CASE_STATUS_LABEL,
  PRE_STAGE_LABEL,
  preCaseSchema,
  promoteSchema,
  createCaseSchema,
  caseSchema,
  noteSchema,
  partySchema,
  toCaseData,
  type CaseInput,
  type CreateCaseInput,
  type NoteInput,
  type PartyInput,
  type PreCaseInput,
  type PreStage,
  type PromoteInput,
} from "@/modules/cases/schemas";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { PAGE_SIZE } from "./client.service";
import { isUniqueViolation } from "./db-errors";
import { runWorkflows } from "./workflow.service";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { assertProcessCapacity } from "./plan.service";
import { closingSchema, isClosing, looseEnds, looseEndsSummary, ORIGINALS_LABEL, type ClosingInput } from "./case-closing.service";

/**
 * Visibilidade de processos. Processos sigilosos só aparecem para membros da equipe do processo e para quem
 * administra o escritório (`organization:manage`). Aplicada em TODA leitura de processo e de seus filhos.
 */
export function caseVisibility(ctx: TenantContext): Prisma.CaseWhereInput {
  if (can(ctx, "organization:manage")) return {};
  return { OR: [{ confidential: false }, { members: { some: { userId: ctx.userId } } }] };
}

/**
 * IDs dos processos que o usuário NÃO pode ver (sigilosos fora da equipe). Vazio para quem administra.
 * Atenção: `NOT: {}` no Prisma não filtra nada — por isso o caso "vê tudo" é tratado à parte.
 */
export async function hiddenCaseIds(ctx: TenantContext, client: Tx | typeof db = db): Promise<string[]> {
  const vis = caseVisibility(ctx);
  if (Object.keys(vis).length === 0) return [];
  return (await client.case.findMany({ where: { organizationId: ctx.organizationId, NOT: vis }, select: { id: true } })).map((c) => c.id);
}

/**
 * Apaga de textos livres (mensagens e registro do robô) o número dos processos sigilosos que esta pessoa não vê,
 * em qualquer máscara. Devolve também os ids escondidos.
 */
export async function hiddenCaseRedactor(ctx: TenantContext) {
  const hidden = await hiddenCaseIds(ctx);
  const rows = hidden.length ? await db.case.findMany({ where: { organizationId: ctx.organizationId, id: { in: hidden } }, select: { id: true, number: true } }) : [];
  const patterns = rows.flatMap((c) => {
    const digits = (c.number ?? "").replace(/\D/g, "");
    return [new RegExp(c.id, "g"), ...(digits.length >= 10 ? [new RegExp(digits.split("").join("[.\\-]?"), "g")] : [])];
  });
  const redact = <T extends string | null>(text: T): T => (text === null ? text : patterns.reduce<string>((t, p) => t.replace(p, "(processo restrito)"), text) as T);
  return { hidden, redact };
}

/** Garante que o processo existe NESTE escritório, não foi excluído e é visível ao usuário. Caso contrário, "não encontrado". */
export async function assertCaseVisible(ctx: TenantContext, caseId: string, client: Tx | typeof db = db) {
  const found = await client.case.findFirst({
    where: { AND: [{ id: caseId, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] },
    select: { id: true, number: true, title: true, status: true, confidential: true },
  });
  if (!found) throw new NotFoundError("Processo não encontrado.");
  return found;
}

export type CaseListFilters = { movedFrom?: string; movedTo?: string; stillFrom?: string; stillTo?: string;
  q?: string;
  status?: (typeof import("@/modules/cases/schemas").CASE_STATUSES)[number];
  area?: string;
  departmentId?: string;
  nature?: (typeof import("@/modules/cases/schemas").CASE_NATURES)[number];
  responsibleId?: string;
  /** Qualquer vínculo com o processo (responsável, colaborador…): é o que os cartões "meus processos" contam. */
  memberId?: string;
  /** Só processos sem nenhuma movimentação nos últimos N dias (cartão "Processos parados"). */
  idleDays?: number;
  clientId?: string;
  /** 3.0-F1: "only" = só o acervo; padrão = só a carteira ativa (fora do acervo); "all" = tudo. */
  acervo?: "only" | "all";
  sort?: "asc" | "desc";
  page?: number;
  /** Itens por página (só valores de CASE_PAGE_SIZES; outro valor cai no padrão). */
  pageSize?: number;
  /** Visão em quadro: traz até 200 processos sem paginação. */
  board?: boolean;
  /** Ordem escolhida no cabeçalho da lista: título ou valor da causa; "-" inverte. */
  order?: "titulo" | "-titulo" | "valor" | "-valor";
};

/** Tamanhos de página aceitos na lista de processos. */
export const CASE_PAGE_SIZES = [10, 20, 50, 100] as const;

/** Filtros da lista de processos, com o sigilo: usados pela tela e pela exportação. */
export async function caseListWhere(ctx: TenantContext, f: CaseListFilters): Promise<Prisma.CaseWhereInput> {
  const and: Prisma.CaseWhereInput[] = [{ organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)];
  if (f.status) and.push({ status: f.status });
  if (f.area) and.push({ area: f.area });
  if (f.departmentId) and.push({ departmentId: f.departmentId });
  if (f.nature) and.push({ nature: f.nature });
  // "nenhum" = sem responsável (é o que o cartão "Processos sem responsável" conta)
  if (f.responsibleId === "nenhum") and.push({ members: { none: { role: "RESPONSIBLE" } } });
  else if (f.responsibleId) and.push({ members: { some: { userId: f.responsibleId, role: "RESPONSIBLE" } } });
  if (f.memberId) and.push({ members: { some: { userId: f.memberId } } });
  if (f.idleDays) and.push({ NOT: { events: { some: { occurredAt: { gte: new Date(Date.now() - f.idleDays * 86_400_000) } } } } });
  if (f.clientId) and.push({ parties: { some: { clientId: f.clientId } } });
  // "Movimentação" é andamento do tribunal (importado), o mesmo da coluna "Últ. do tribunal"
  const range = (from?: string, to?: string) => ({ source: "IMPORTED" as const, occurredAt: { ...(from ? { gte: zonedToUtc(from, "00:00", ctx.timezone) } : {}), ...(to ? { lt: zonedToUtc(addDays(to, 1), "00:00", ctx.timezone) } : {}) } });
  if (f.movedFrom || f.movedTo) {
    // a ÚLTIMA movimentação cai no intervalo: tem andamento nele e nenhum depois do fim
    and.push({ events: { some: range(f.movedFrom, f.movedTo) } });
    if (f.movedTo) and.push({ NOT: { events: { some: range(addDays(f.movedTo, 1)) } } });
  }
  if (f.stillFrom || f.stillTo) and.push({ NOT: { events: { some: range(f.stillFrom, f.stillTo) } } });
  if (f.acervo === "only") and.push({ archivedAt: { not: null } });
  else if (f.acervo !== "all") and.push({ archivedAt: null });
  const q = f.q?.trim().slice(0, 80);
  if (q) {
    const digits = onlyDigits(q);
    const or: Prisma.CaseWhereInput[] = [
      { title: { contains: q, mode: "insensitive" } },
      { legacyNumber: { contains: q, mode: "insensitive" } },
      { parties: { some: { name: { contains: q, mode: "insensitive" } } } },
      // nome atual do cliente (a parte guarda uma cópia do nome na data do vínculo)
      { parties: { some: { client: { name: { contains: q, mode: "insensitive" } } } } },
    ];
    if (digits.length >= 4) {
      // o número é armazenado formatado; procuramos pelos dígitos convertendo no banco
      const ids = await db.$queryRaw<{ id: string }[]>`
        SELECT id FROM cases WHERE organization_id = ${ctx.organizationId}::uuid AND deleted_at IS NULL
        AND regexp_replace(coalesce(number, ''), '\\D', '', 'g') LIKE ${`%${digits}%`} LIMIT 200`;
      or.push({ id: { in: ids.map((r) => r.id) } });
    } else if (q.includes(".") || q.includes("-")) or.push({ number: { contains: q } });
    and.push({ OR: or });
  }
  return { AND: and };
}

export async function listCases(ctx: TenantContext, f: CaseListFilters = {}) {
  assertCan(ctx, "cases:read");
  const size = (CASE_PAGE_SIZES as readonly number[]).includes(f.pageSize ?? 0) ? (f.pageSize as number) : PAGE_SIZE;
  let page = Number.isFinite(f.page) ? Math.min(100_000, Math.max(1, Math.trunc(f.page!))) : 1;
  const where = await caseListWhere(ctx, f);
  const take = f.board ? 200 : size;
  const dir = f.order?.startsWith("-") ? "desc" as const : "asc" as const;
  const chosen: Prisma.CaseOrderByWithRelationInput | null = f.order?.endsWith("titulo") ? { title: dir } : f.order?.endsWith("valor") ? { claimValue: { sort: dir, nulls: "last" } } : null;
  const orderBy: Prisma.CaseOrderByWithRelationInput[] = chosen ? [chosen, { id: "asc" }] : f.acervo === "only"
    ? [{ archivedAt: f.sort ?? "desc" }, { id: "asc" }]
    : [{ updatedAt: "desc" }, { id: "asc" }];
  const select = {
    id: true, number: true, legacyNumber: true, title: true, area: true, subject: true, nature: true, preStage: true, department: { select: { id: true, name: true } }, court: true, status: true, phase: true, confidential: true, claimValue: true, updatedAt: true, archivedAt: true, courtMonitoring: true,
    parties: { where: { isOurClient: true }, select: { name: true, clientId: true, client: { select: { name: true } } }, take: 3 },
    members: { where: { role: "RESPONSIBLE" }, select: { user: { select: { id: true, name: true } } }, take: 1 },
  } satisfies Prisma.CaseSelect;
  const fetchPage = (p: number) => db.case.findMany({ where, orderBy, skip: f.board ? 0 : (p - 1) * size, take, select });
  // contagem e página em paralelo, com os mesmos filtros; só a página pedida é lida
  const [total, firstRows] = await Promise.all([db.case.count({ where }), fetchPage(page)]);
  const pages = f.board ? 1 : Math.max(1, Math.ceil(total / size));
  let rows = firstRows;
  if (!f.board && page > pages) {
    // página fora do intervalo (ex.: filtro encolheu a lista): mostra a última página
    page = pages;
    rows = await fetchPage(page);
  }
  return {
    total,
    page,
    pageSize: take,
    pages,
    truncated: f.board ? total > rows.length : false,
    items: rows.map((r) => ({ ...r, responsible: r.members[0]?.user ?? null, members: undefined })),
  };
}

export async function getCase(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:read");
  const c = await db.case.findFirst({
    where: { AND: [{ id, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] },
    include: {
      department: true,
      lead: { select: { id: true, name: true } },
      parties: { orderBy: [{ isOurClient: "desc" }, { createdAt: "asc" }], include: { client: { select: { id: true, name: true, deletedAt: true } } } },
      members: { orderBy: [{ role: "asc" }, { createdAt: "asc" }], include: { user: { select: { id: true, name: true, email: true } } } },
    },
  });
  if (!c) throw new NotFoundError("Processo não encontrado.");
  return c;
}

/** Processos vinculados a um cliente (respeitando sigilo). */
export async function listCasesForClient(ctx: TenantContext, clientId: string) {
  assertCan(ctx, "cases:read");
  return db.case.findMany({
    where: { AND: [{ organizationId: ctx.organizationId, deletedAt: null, parties: { some: { clientId } } }, caseVisibility(ctx)] },
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: { id: true, number: true, title: true, status: true, area: true, updatedAt: true },
  });
}

// ---------- utilidades internas ----------

export async function logCaseEvent(
  tx: Tx,
  ctx: TenantContext,
  caseId: string,
  e: { source?: "INTERNAL" | "AUTOMATIC"; kind: string; title: string; description?: string | null; occurredAt?: Date },
) {
  await tx.caseEvent.create({
    data: {
      organizationId: ctx.organizationId,
      caseId,
      source: e.source ?? "AUTOMATIC",
      kind: e.kind,
      title: e.title,
      description: e.description ?? null,
      occurredAt: e.occurredAt ?? new Date(),
      createdById: ctx.userId,
    },
  });
}

export async function assertActiveMember(ctx: TenantContext, userId: string) {
  const m = await db.membership.findFirst({
    where: { organizationId: ctx.organizationId, userId, status: "ACTIVE" },
    select: { user: { select: { name: true } } },
  });
  if (!m) throw new ValidationError("Usuário inválido para este escritório.", { responsibleId: ["Selecione um membro ativo do escritório."] });
  return m.user.name;
}

async function assertNumberFree(ctx: TenantContext, number: string | null, ignoreId?: string) {
  if (!number) return;
  const dup = await db.case.findFirst({
    where: { organizationId: ctx.organizationId, number, deletedAt: null, ...(ignoreId ? { id: { not: ignoreId } } : {}) },
    select: { title: true },
  });
  if (dup) throw new ConflictError(`Já existe um processo com este número neste escritório: ${dup.title}.`);
}

async function setResponsibleTx(tx: Tx, ctx: TenantContext, caseId: string, userId: string) {
  await tx.caseMember.updateMany({ where: { caseId, organizationId: ctx.organizationId, role: "RESPONSIBLE", userId: { not: userId } }, data: { role: "COLLABORATOR" } });
  await tx.caseMember.upsert({
    where: { caseId_userId: { caseId, userId } },
    create: { caseId, userId, organizationId: ctx.organizationId, role: "RESPONSIBLE" },
    update: { role: "RESPONSIBLE" },
  });
}

/** Departments classify work; they never grant access to confidential cases. */
export async function listCaseDepartments(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  return db.caseDepartment.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { name: "asc" } });
}

export async function renameCaseDepartment(ctx: TenantContext, id: string, name: string) {
  assertCan(ctx, "organization:manage");
  const clean = name.trim();
  if (clean.length < 2 || clean.length > 80) throw new ValidationError("Informe um nome entre 2 e 80 caracteres.");
  const row = await db.caseDepartment.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!row) throw new NotFoundError("Departamento não encontrado.");
  await db.$transaction(async tx => {
    await tx.caseDepartment.update({ where: { id }, data: { name: clean } });
    await audit({ action: "case_department.rename", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case_department", resourceId: id, meta: ctx.meta }, tx);
  });
}

async function resolveDepartment(tx: Tx, ctx: TenantContext, area: string | null, selected?: string) {
  if (selected) {
    const row = await tx.caseDepartment.findFirst({ where: { id: selected, organizationId: ctx.organizationId } });
    if (!row) throw new ValidationError("Departamento inválido.", { departmentId: ["Escolha um departamento deste escritório."] });
    return row.id;
  }
  if (!area) return null;
  return (await tx.caseDepartment.upsert({ where: { organizationId_area: { organizationId: ctx.organizationId, area } }, create: { organizationId: ctx.organizationId, name: area, area }, update: {} })).id;
}

// ---------- criação / edição ----------

export async function createCase(ctx: TenantContext, raw: CreateCaseInput) {
  assertCan(ctx, "cases:write");
  const input = createCaseSchema.parse(raw);
  const data = toCaseData(input);
  if (data.number && input.nature && input.nature !== "JUDICIAL") throw new ValidationError("Um cadastro com número CNJ deve ter natureza Processo judicial.", { nature: ["Selecione Processo judicial para informar um número CNJ."] });
  await assertNumberFree(ctx, data.number);
  const responsibleId = input.responsibleId || ctx.userId;
  await assertActiveMember(ctx, responsibleId);

  let client: { id: string; name: string; document: string | null } | null = null;
  if (input.clientId) {
    assertCan(ctx, "clients:read");
    client = await db.client.findFirst({ where: { id: input.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, document: true } });
    if (!client) throw new ValidationError("Cliente não encontrado.", { clientId: ["Selecione um cliente válido."] });
  }

  try {
    const created = await db.$transaction(async (tx) => {
      await assertProcessCapacity(tx, ctx.organizationId);
      const departmentId = await resolveDepartment(tx, ctx, data.area, input.departmentId);
      const nature = input.nature ?? (data.number ? "JUDICIAL" : "CASE");
      const c = await tx.case.create({ data: { ...data, nature, preStage: nature === "CASE" ? "TRIAGEM" : null, departmentId, organizationId: ctx.organizationId, createdById: ctx.userId } });
      await tx.caseMember.create({ data: { caseId: c.id, organizationId: ctx.organizationId, userId: responsibleId, role: "RESPONSIBLE" } });
      // quem cadastra sempre mantém acesso (relevante para processos sigilosos)
      if (responsibleId !== ctx.userId) {
        await tx.caseMember.create({ data: { caseId: c.id, organizationId: ctx.organizationId, userId: ctx.userId, role: "COLLABORATOR" } });
      }
      if (client) {
        await tx.caseParty.create({
          data: { caseId: c.id, organizationId: ctx.organizationId, clientId: client.id, role: input.clientRole, name: client.name, document: client.document, isOurClient: true },
        });
      }
      await logCaseEvent(tx, ctx, c.id, { kind: "CASE_CREATED", title: c.nature === "JUDICIAL" ? "Processo judicial cadastrado no sistema" : "Caso cadastrado no sistema" });
      await audit(
        { action: "case.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: c.id, metadata: { confidential: c.confidential }, meta: ctx.meta },
        tx,
      );
      return c;
    });
    await emitWebhookEvent(ctx.organizationId, "case.created", { caseId: created.id });
    await runWorkflows(ctx, "CASE_CREATED", { type: "case", id: created.id, userId: ctx.userId, label: created.title, baseDate: todayYmd(ctx.timezone), caseId: created.id, clientId: input.clientId || null });
    return created;
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Já existe um processo com este número neste escritório.");
    throw err;
  }
}

const FIELD_LABEL: Record<string, string> = {
  nature: "natureza", number: "número", legacyNumber: "número antigo", title: "título", area: "área", court: "tribunal/órgão", courtUnit: "vara/unidade", courtState: "UF",
  subject: "assunto", claimValue: "valor da causa", phase: "fase", distributedAt: "data de distribuição", confidential: "sigilo", notes: "observações",
};

export async function updateCase(ctx: TenantContext, id: string, raw: CaseInput) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, id);
  const existing = await db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId } });
  const input = caseSchema.parse(raw);
  const data = toCaseData(input);
  if (input.nature === undefined && data.number) data.nature = "JUDICIAL";
  if (data.number && input.nature && input.nature !== "JUDICIAL") throw new ValidationError("Um cadastro com número CNJ deve ter natureza Processo judicial.", { nature: ["Selecione Processo judicial para informar um número CNJ."] });
  await assertNumberFree(ctx, data.number, id);
  if (input.responsibleId) await assertActiveMember(ctx, input.responsibleId);

  const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
  const changed = (Object.keys(FIELD_LABEL) as (keyof typeof data)[]).filter((k) => k in data && norm(data[k]) !== norm(existing[k as keyof typeof existing]));
  const statusChanged = existing.status !== data.status;
  if (isClosing(existing.status, data.status)) await assertNoLooseEnds(ctx, id);

  try {
    await db.$transaction(async (tx) => {
      const departmentId = input.departmentId === undefined && data.area === existing.area
        ? existing.departmentId : await resolveDepartment(tx, ctx, data.area, input.departmentId);
      const nextNature = data.nature ?? existing.nature;
      const becameJudicial = existing.nature === "CASE" && nextNature === "JUDICIAL";
      const becamePre = existing.nature !== "CASE" && nextNature === "CASE";
      await tx.case.update({
        where: { id },
        data: {
          ...data, departmentId,
          // número corrigido: o que o DataJud disse valia para o número antigo
          ...(changed.includes("number") ? { datajudSyncedAt: null, datajudClass: null, datajudCourtUnit: null } : {}),
          ...(becameJudicial ? { judicializedAt: new Date() } : {}),
          ...(becamePre && !existing.preStage ? { preStage: "TRIAGEM" } : {}),
        },
      });
      if (changed.includes("number")) await tx.caseDatajudState.deleteMany({ where: { caseId: id, organizationId: ctx.organizationId } });
      if (becameJudicial) await logCaseEvent(tx, ctx, id, { kind: "JUDICIALIZED", title: "Caso pré-processual virou processo judicial", description: data.number ? `Número ${data.number}.` : null });
      if (departmentId !== existing.departmentId) await logCaseEvent(tx, ctx, id, { kind: "DEPARTMENT_CHANGED", title: "Departamento alterado" });
      if (input.responsibleId) {
        const current = await tx.caseMember.findFirst({ where: { caseId: id, role: "RESPONSIBLE" }, select: { userId: true } });
        if (current?.userId !== input.responsibleId) {
          await setResponsibleTx(tx, ctx, id, input.responsibleId);
          await logCaseEvent(tx, ctx, id, { kind: "RESPONSIBLE_CHANGED", title: "Responsável alterado" });
        }
      }
      if (changed.length) {
        await logCaseEvent(tx, ctx, id, { kind: "CASE_UPDATED", title: "Dados do processo atualizados", description: `Campos alterados: ${changed.map((k) => FIELD_LABEL[k]).join(", ")}.` });
      }
      if (statusChanged) {
        await logCaseEvent(tx, ctx, id, {
          kind: "STATUS_CHANGED",
          title: `Situação alterada para "${CASE_STATUS_LABEL[data.status]}"`,
          description: `De "${CASE_STATUS_LABEL[existing.status]}" para "${CASE_STATUS_LABEL[data.status]}".`,
        });
      }
      await audit(
        { action: "case.update", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, metadata: { fields: changed, statusChanged }, meta: ctx.meta },
        tx,
      );
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Já existe um processo com este número neste escritório.");
    throw err;
  }
}

/** Fechar com ponta solta só pela tela de encerramento, que pede o motivo. */
async function assertNoLooseEnds(ctx: TenantContext, id: string) {
  const ends = await looseEnds(ctx, id);
  if (ends.length) throw new ConflictError(`Há pontas soltas: ${looseEndsSummary(ends)}. Para encerrar assim mesmo, use a tela de encerramento do processo e informe o motivo.`);
}

/** O que a tela "Encerrar" mostra. */
export async function getClosing(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:write");
  const kase = await assertCaseVisible(ctx, id);
  return { kase, ends: await looseEnds(ctx, id) };
}

/** Porta de saída: confere as pontas soltas, pergunta dos originais e registra na linha do tempo. */
export async function closeCase(ctx: TenantContext, id: string, status: "CLOSED" | "ARCHIVED", raw: ClosingInput) {
  assertCan(ctx, "cases:write");
  const kase = await assertCaseVisible(ctx, id);
  if (!isClosing(kase.status, status)) throw new ConflictError("Este processo já está encerrado ou arquivado.");
  const input = closingSchema.parse(raw);
  if (input.originals === "STILL_HERE" && input.originalsNote.length < 3) throw new ValidationError("Diga quais originais ficaram.", { originalsNote: ["Anote o que está no escritório."] });
  const ends = await looseEnds(ctx, id);
  const loose = ends.length > 0 || input.originals === "STILL_HERE";
  if (loose && input.reason.length < 5) throw new ValidationError("Há pontas soltas: informe o motivo para encerrar assim mesmo.", { reason: ["Informe o motivo."] });
  const note = [
    `Originais: ${ORIGINALS_LABEL[input.originals]}${input.originalsNote ? ` (${input.originalsNote})` : ""}.`,
    ends.length ? `Pontas soltas ao encerrar: ${looseEndsSummary(ends)}.` : "O sistema não encontrou pendências registradas.",
    loose ? `Motivo: ${input.reason}` : "",
  ].filter(Boolean).join(" ");
  await db.$transaction(async (tx) => {
    const res = await tx.case.updateMany({ where: { id, organizationId: ctx.organizationId, status: kase.status }, data: { status } });
    if (!res.count) throw new ConflictError("A situação mudou. Recarregue a página.");
    await logCaseEvent(tx, ctx, id, { kind: "STATUS_CHANGED", title: `Situação alterada para "${CASE_STATUS_LABEL[status]}"`, description: note });
    await audit({ action: "case.status_change", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, metadata: { from: kase.status, to: status, looseEnds: Object.fromEntries(ends.map((e) => [e.key, e.count])), originals: input.originals }, meta: ctx.meta }, tx);
  });
}

export async function changeCaseStatus(ctx: TenantContext, id: string, status: CaseInput["status"]) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, id);
  const existing = await db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, select: { status: true } });
  if (existing.status === status) return;
  if (isClosing(existing.status, status)) await assertNoLooseEnds(ctx, id);
  await db.$transaction(async (tx) => {
    await tx.case.update({ where: { id }, data: { status } });
    await logCaseEvent(tx, ctx, id, {
      kind: "STATUS_CHANGED",
      title: `Situação alterada para "${CASE_STATUS_LABEL[status]}"`,
      description: `De "${CASE_STATUS_LABEL[existing.status]}" para "${CASE_STATUS_LABEL[status]}".`,
    });
    await audit({ action: "case.status_change", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, metadata: { from: existing.status, to: status }, meta: ctx.meta }, tx);
  });
}

// ---------- pré-processual ----------

/** Muda a etapa de um caso pré-processual. Só vale para natureza "Caso (pré-processual)". */
export async function changePreStage(ctx: TenantContext, id: string, stage: PreStage) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, id);
  const existing = await db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, select: { nature: true, preStage: true, status: true } });
  if (existing.nature !== "CASE") throw new ValidationError("A etapa pré-processual só existe em casos pré-processuais.");
  if (existing.preStage === stage) return;
  if (stage === "RESOLVIDO_SEM_ACAO" && isClosing(existing.status, "CLOSED")) await assertNoLooseEnds(ctx, id);
  await db.$transaction(async (tx) => {
    await tx.case.update({ where: { id }, data: { preStage: stage, ...(stage === "RESOLVIDO_SEM_ACAO" ? { status: "CLOSED" } : {}) } });
    const from = existing.preStage ? PRE_STAGE_LABEL[existing.preStage as PreStage] : null;
    await logCaseEvent(tx, ctx, id, {
      kind: "PRE_STAGE_CHANGED",
      title: `Etapa pré-processual: "${PRE_STAGE_LABEL[stage]}"`,
      description: from ? `De "${from}" para "${PRE_STAGE_LABEL[stage]}".` : null,
    });
    await audit({ action: "case.pre_stage_change", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, metadata: { from: existing.preStage, to: stage }, meta: ctx.meta }, tx);
  });
}

/**
 * Converte um caso pré-processual em processo judicial, preservando tudo o que já existe (linha do tempo,
 * documentos, tarefas, partes, vínculo com o lead). Grava o número CNJ e a data da conversão.
 */
export async function promoteToJudicial(ctx: TenantContext, id: string, raw: PromoteInput) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, id);
  const input = promoteSchema.parse(raw);
  const existing = await db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, select: { nature: true, status: true } });
  if (existing.nature !== "CASE") throw new ValidationError("Só casos pré-processuais podem ser convertidos em processo judicial.");
  const number = formatCnj(input.number);
  await assertNumberFree(ctx, number, id);
  try {
    await db.$transaction(async (tx) => {
      await tx.case.update({
        where: { id },
        data: {
          nature: "JUDICIAL", number, judicializedAt: new Date(),
          court: input.court.trim() || undefined,
          courtUnit: input.courtUnit.trim() || undefined,
          courtState: input.courtState ? input.courtState.toUpperCase() : undefined,
          distributedAt: input.distributedAt ? new Date(`${input.distributedAt}T00:00:00Z`) : undefined,
          ...(existing.status === "CLOSED" || existing.status === "ARCHIVED" ? { status: "ACTIVE" } : {}),
        },
      });
      await logCaseEvent(tx, ctx, id, { kind: "JUDICIALIZED", title: "Caso pré-processual virou processo judicial", description: `Número ${number}.` });
      await audit({ action: "case.judicialize", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, metadata: { number }, meta: ctx.meta }, tx);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ConflictError("Já existe um processo com este número neste escritório.");
    throw err;
  }
}

/**
 * Cria um caso pré-processual dentro de uma transação já aberta (usado pelo CRM ao fechar um lead).
 * O cliente entra como parte (nosso cliente) e quem cria fica responsável.
 */
export async function createPreCaseTx(tx: Tx, ctx: TenantContext, p: { clientId: string; leadId: string | null; input: PreCaseInput }) {
  assertCan(ctx, "cases:write");
  const input = preCaseSchema.parse(p.input);
  const client = await tx.client.findFirst({ where: { id: p.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, document: true } });
  if (!client) throw new ValidationError("Cliente não encontrado.");
  await assertProcessCapacity(tx, ctx.organizationId);
  const area = input.area.trim() || null;
  const departmentId = await resolveDepartment(tx, ctx, area, undefined);
  const c = await tx.case.create({
    data: {
      organizationId: ctx.organizationId, nature: "CASE", preStage: "TRIAGEM", leadId: p.leadId, title: input.title.trim(), area,
      subject: input.subject.trim() || null, status: "ACTIVE", confidential: false, departmentId, createdById: ctx.userId,
    },
  });
  await tx.caseMember.create({ data: { caseId: c.id, organizationId: ctx.organizationId, userId: ctx.userId, role: "RESPONSIBLE" } });
  await tx.caseParty.create({ data: { caseId: c.id, organizationId: ctx.organizationId, clientId: client.id, role: "PLAINTIFF", name: client.name, document: client.document, isOurClient: true } });
  await logCaseEvent(tx, ctx, c.id, { kind: "CASE_CREATED", title: p.leadId ? "Caso pré-processual aberto a partir do CRM" : "Caso pré-processual cadastrado no sistema" });
  await audit({ action: "case.create", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: c.id, metadata: { confidential: false, nature: "CASE", leadId: p.leadId }, meta: ctx.meta }, tx);
  return c;
}

/** Avisos externos depois que o caso pré-processual foi criado (fora da transação). */
export async function afterPreCaseCreated(ctx: TenantContext, c: { id: string; title: string }, clientId: string) {
  await emitWebhookEvent(ctx.organizationId, "case.created", { caseId: c.id });
  await runWorkflows(ctx, "CASE_CREATED", { type: "case", id: c.id, userId: ctx.userId, label: c.title, baseDate: todayYmd(ctx.timezone), caseId: c.id, clientId });
}

/** 3.0-F1: move o processo para o acervo (ou de volta à carteira). Não exclui nada. */
export async function setCaseAcervo(ctx: TenantContext, id: string, inAcervo: boolean) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, id);
  const existing = await db.case.findFirstOrThrow({ where: { id, organizationId: ctx.organizationId }, select: { archivedAt: true } });
  if ((existing.archivedAt !== null) === inAcervo) return;
  await db.$transaction(async (tx) => {
    await tx.case.update({ where: { id }, data: { archivedAt: inAcervo ? new Date() : null } });
    await logCaseEvent(tx, ctx, id, { kind: inAcervo ? "ACERVO_IN" : "ACERVO_OUT", title: inAcervo ? "Processo movido para o acervo" : "Processo devolvido à carteira ativa" });
    await audit({ action: inAcervo ? "case.acervo_in" : "case.acervo_out", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, meta: ctx.meta }, tx);
  });
}

export async function archiveCase(ctx: TenantContext, id: string) {
  assertCan(ctx, "cases:delete");
  await assertCaseVisible(ctx, id);
  await db.case.update({ where: { id }, data: { deletedAt: new Date() } });
  await audit({ action: "case.delete", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: id, meta: ctx.meta });
}

// ---------- partes ----------

export async function addParty(ctx: TenantContext, caseId: string, raw: PartyInput) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const input = partySchema.parse(raw);
  let name = input.name;
  let document: string | null = input.document ? onlyDigits(input.document) || input.document : null;
  let clientId: string | null = null;
  let registryId: string | null = null;
  const lawyerName: string | null = input.lawyerName || null;
  if (input.registryId && !input.clientId) {
    const reg = await db.partyRegistry.findFirst({ where: { id: input.registryId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, document: true } });
    if (!reg) throw new ValidationError("Parte não encontrada no cadastro.", { registryId: ["Selecione uma parte válida."] });
    const dup = await db.caseParty.findFirst({ where: { caseId, registryId: reg.id }, select: { id: true } });
    if (dup) throw new ConflictError("Esta parte já está neste processo.");
    registryId = reg.id;
    name = reg.name;
    document = reg.document;
  } else if (input.clientId) {
    assertCan(ctx, "clients:read");
    const client = await db.client.findFirst({ where: { id: input.clientId, organizationId: ctx.organizationId, deletedAt: null }, select: { id: true, name: true, document: true } });
    if (!client) throw new ValidationError("Cliente não encontrado.", { clientId: ["Selecione um cliente válido."] });
    const dup = await db.caseParty.findFirst({ where: { caseId, clientId: client.id }, select: { id: true } });
    if (dup) throw new ConflictError("Este cliente já é parte neste processo.");
    clientId = client.id;
    name = client.name;
    document = client.document;
  }
  const party = await db.$transaction(async (tx) => {
    if (!clientId && !registryId && input.saveToRegistry) {
      const existing = document ? await tx.partyRegistry.findFirst({ where: { organizationId: ctx.organizationId, deletedAt: null, document }, select: { id: true } }) : null;
      registryId = existing?.id ?? (await tx.partyRegistry.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, kind: document && document.length === 14 ? "COMPANY" : "PERSON", name, document } })).id;
    }
    const p = await tx.caseParty.create({
      data: { caseId, organizationId: ctx.organizationId, clientId, registryId, role: input.role, name, document, lawyerName, isOurClient: clientId !== null },
    });
    await logCaseEvent(tx, ctx, caseId, { kind: "PARTY_ADDED", title: `Parte adicionada: ${name}` });
    await audit({ action: "case.party_add", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { partyId: p.id }, meta: ctx.meta }, tx);
    return p;
  });
  return party;
}

export async function removeParty(ctx: TenantContext, caseId: string, partyId: string) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const party = await db.caseParty.findFirst({ where: { id: partyId, caseId, organizationId: ctx.organizationId } });
  if (!party) throw new NotFoundError("Parte não encontrada.");
  await db.$transaction(async (tx) => {
    await tx.caseParty.delete({ where: { id: partyId } });
    await logCaseEvent(tx, ctx, caseId, { kind: "PARTY_REMOVED", title: `Parte removida: ${party.name}` });
    await audit({ action: "case.party_remove", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { partyId }, meta: ctx.meta }, tx);
  });
}

// ---------- equipe do processo ----------

export async function addCaseMember(ctx: TenantContext, caseId: string, userId: string, role: "RESPONSIBLE" | "COLLABORATOR") {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const name = await assertActiveMember(ctx, userId);
  await db.$transaction(async (tx) => {
    if (role === "RESPONSIBLE") await setResponsibleTx(tx, ctx, caseId, userId);
    else {
      const current = await tx.caseMember.findUnique({ where: { caseId_userId: { caseId, userId } } });
      if (current) throw new ConflictError("Este membro já faz parte da equipe do processo.");
      await tx.caseMember.create({ data: { caseId, userId, organizationId: ctx.organizationId, role } });
    }
    await logCaseEvent(tx, ctx, caseId, {
      kind: role === "RESPONSIBLE" ? "RESPONSIBLE_CHANGED" : "MEMBER_ADDED",
      title: role === "RESPONSIBLE" ? `Responsável definido: ${name}` : `Equipe: ${name} adicionado(a)`,
    });
    await audit({ action: "case.member_add", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { memberUserId: userId, role }, meta: ctx.meta }, tx);
  });
}

export async function removeCaseMember(ctx: TenantContext, caseId: string, userId: string) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const member = await db.caseMember.findUnique({ where: { caseId_userId: { caseId, userId } }, include: { user: { select: { name: true } } } });
  if (!member || member.organizationId !== ctx.organizationId) throw new NotFoundError("Membro não encontrado na equipe do processo.");
  const c = await db.case.findFirstOrThrow({ where: { id: caseId, organizationId: ctx.organizationId }, select: { confidential: true } });
  if (c.confidential && member.userId === ctx.userId && !can(ctx, "organization:manage")) {
    throw new ForbiddenError("Você não pode se remover de um processo sigiloso, pois perderia o acesso a ele.");
  }
  await db.$transaction(async (tx) => {
    await tx.caseMember.delete({ where: { id: member.id } });
    await logCaseEvent(tx, ctx, caseId, { kind: "MEMBER_REMOVED", title: `Equipe: ${member.user.name} removido(a)` });
    await audit({ action: "case.member_remove", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, metadata: { memberUserId: userId }, meta: ctx.meta }, tx);
  });
}

/** Opções para seletores de processo (até 200, respeitando sigilo; exclui arquivados). */
export async function listCaseOptions(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  return db.case.findMany({
    where: { AND: [{ organizationId: ctx.organizationId, deletedAt: null, status: { not: "ARCHIVED" } }, caseVisibility(ctx)] },
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: { id: true, title: true, number: true, ...caseClientSelect },
  }).then((rows) => rows.map(withClient));
}

/** Cliente do escritório no processo, para o formulário preencher sozinho ao escolher o processo. */
const caseClientSelect = {
  parties: { where: { isOurClient: true, client: { deletedAt: null } }, orderBy: { createdAt: "asc" as const }, take: 1, select: { client: { select: { id: true, name: true } } } },
};
function withClient({ parties, ...c }: { id: string; title: string; number: string | null; parties: { client: { id: string; name: string } | null }[] }) {
  return { ...c, client: parties[0]?.client ?? null };
}

/**
 * Busca de processos para seletores (ex.: lançamento do financeiro). Com `clientId`, só os processos em que o cliente
 * é parte. Busca pelo título ou pelo número (com ou sem pontuação). Respeita sigilo e visibilidade.
 */
export async function searchCaseOptions(ctx: TenantContext, opts: { q?: string; clientId?: string | null }) {
  assertCan(ctx, "cases:read");
  const term = (opts.q ?? "").trim().slice(0, 80);
  const digits = term.replace(/\D/g, "");
  // Número digitado sem pontuação: casa com o número guardado formatado (0001234-56.2024.8.26.0100).
  const byDigits = digits.length >= 4
    ? (await db.$queryRaw<{ id: string }[]>`SELECT id FROM cases WHERE organization_id = ${ctx.organizationId}::uuid AND deleted_at IS NULL AND regexp_replace(coalesce(number, ''), '\\D', '', 'g') LIKE ${`%${digits}%`} LIMIT 200`).map((r) => r.id)
    : [];
  const or: Prisma.CaseWhereInput[] = term
    ? [{ title: { contains: term, mode: "insensitive" } }, { number: { contains: term } }, ...(byDigits.length ? [{ id: { in: byDigits } }] : [])]
    : [];
  const rows = await db.case.findMany({
    where: {
      AND: [
        { organizationId: ctx.organizationId, deletedAt: null, status: { not: "ARCHIVED" } },
        caseVisibility(ctx),
        ...(opts.clientId ? [{ parties: { some: { clientId: opts.clientId } } }] : []),
        ...(or.length ? [{ OR: or }] : []),
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: 30,
    select: { id: true, title: true, number: true, ...caseClientSelect },
  });
  return rows.map(withClient);
}

export async function listAssignableMembers(ctx: TenantContext) {
  assertCan(ctx, "cases:read");
  const rows = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, status: "ACTIVE" },
    orderBy: { user: { name: "asc" } },
    select: { user: { select: { id: true, name: true } } },
  });
  return rows.map((r) => r.user);
}

// ---------- linha do tempo ----------

/** Total de movimentações do processo (para dizer quantas ainda não estão na tela). */
export async function countCaseEvents(ctx: TenantContext, caseId: string, source?: "IMPORTED" | "INTERNAL" | "AUTOMATIC") {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  return db.caseEvent.count({ where: { caseId, organizationId: ctx.organizationId, kind: { notIn: NON_TIMELINE_KINDS }, ...(source ? { source } : {}) } });
}

/** Registros antigos de honorários: ficam no banco (e na auditoria), mas fora da linha do tempo. */
export const NON_TIMELINE_KINDS = ["FEE_ADDED", "FEE_REMOVED"];
export const CASE_EVENTS_PAGE = 300;
export const CASE_EVENTS_MAX = 3000;

/** Erro técnico de gravação em português simples (sem caminho de pasta nem detalhe de banco na tela). */
function plainSaveError(message: string): string {
  const raw = message.replace(/^LegalOS:\s*/, "").trim();
  if (/ENOSPC|no space left/i.test(raw)) return "O servidor está sem espaço em disco.";
  if (/EACCES|EPERM|EROFS|ENOENT|permission denied/i.test(raw)) return "O servidor não conseguiu gravar o arquivo na pasta de armazenamento (permissão ou pasta indisponível). Avise o suporte.";
  if (!raw || /prisma|invocation|\n|\/[\w.-]+\//i.test(raw)) return "Erro interno ao gravar o arquivo. Avise o suporte.";
  return raw.slice(0, 500);
}

export async function listCaseEvents(ctx: TenantContext, caseId: string, source?: "IMPORTED" | "INTERNAL" | "AUTOMATIC", limit: number = CASE_EVENTS_PAGE) {
  assertCan(ctx, "cases:read");
  await assertCaseVisible(ctx, caseId);
  const events = await db.caseEvent.findMany({
    where: { caseId, organizationId: ctx.organizationId, kind: { notIn: NON_TIMELINE_KINDS }, ...(source ? { source } : {}) },
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(Math.floor(limit) || CASE_EVENTS_PAGE, 1), CASE_EVENTS_MAX),
  });
  const ids = [...new Set(events.map((e) => e.createdById).filter((v): v is string => Boolean(v)))];
  const includeDocuments = can(ctx, "documents:read");
  const [users, attachedDocuments, courtSyncs, storedCourtDocuments, syncStates] = await Promise.all([
    ids.length ? db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : Promise.resolve([]),
    includeDocuments && events.length ? db.caseEventDocument.findMany({
      where: { organizationId: ctx.organizationId, caseId, caseEventId: { in: events.map((event) => event.id) }, document: { deletedAt: null } },
      select: { caseEventId: true, document: { select: { id: true, name: true, mimeType: true, sizeBytes: true, externalKey: true } } },
    }) : Promise.resolve([]),
    includeDocuments ? db.courtSync.findMany({
      where: { organizationId: ctx.organizationId, caseId },
      orderBy: { retrievedAt: "desc" },
      select: { source: true, documentManifest: true },
    }) : Promise.resolve([]),
    // Todos os anexos do tribunal já gravados neste processo: salvo em qualquer rodada ou grau vale como salvo.
    includeDocuments ? db.document.findMany({
      where: { organizationId: ctx.organizationId, caseId, externalKey: { startsWith: "court:" } },
      select: { id: true, name: true, mimeType: true, sizeBytes: true, externalKey: true, deletedAt: true },
    }) : Promise.resolve([]),
    // O motivo de um anexo não ter sido gravado fica no ponto de sincronização do robô, não no manifesto.
    includeDocuments ? db.$queryRaw<{ state: { documents?: Record<string, { status?: string; lastError?: string | null } | undefined> } | null }[]>`
      SELECT state FROM eproc_case_sync_states WHERE organization_id = ${ctx.organizationId}::uuid AND case_id = ${caseId}::uuid` : Promise.resolve([]),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const documentsByEvent = new Map<string, Array<{
    id: string | null; externalId: string | null; label: string | null; name: string; mimeType: string | null;
    sizeBytes: number | null; status: "captured" | "pending" | "blocked" | "failed" | "save_failed" | "not_available" | "removed"; error: string | null;
  }>>();
  const pushDocument = (eventKey: string, document: NonNullable<ReturnType<typeof documentsByEvent.get>>[number]) => {
    documentsByEvent.set(eventKey, [...(documentsByEvent.get(eventKey) ?? []), document]);
  };

  for (const linked of attachedDocuments) {
    pushDocument(linked.caseEventId, {
      id: linked.document.id, externalId: null, label: null, name: linked.document.name,
      mimeType: linked.document.mimeType, sizeBytes: linked.document.sizeBytes, status: "captured", error: null,
    });
  }

  if (includeDocuments) {
    const eventByExternalKey = new Map(events.filter((event) => event.externalKey).map((event) => [event.externalKey!, event.id]));
    // Identidade do anexo sem o grau: "court:<tribunal>:<sistema>[-2g]:<processo>:<anexo>".
    const identity = (source: string, externalId: string) => `${source.replace(/-2g$/, "")}|${externalId}`;
    const marker = `:${caseId}:`;
    const stored = new Map<string, (typeof storedCourtDocuments)[number]>();
    for (const document of storedCourtDocuments) {
      const key = document.externalKey!;
      const at = key.indexOf(marker);
      if (at < 0) continue;
      const id = identity(key.slice("court:".length, at), key.slice(at + marker.length));
      if (!stored.has(id) || !document.deletedAt) stored.set(id, document);
    }
    const saveErrors = new Map<string, string>();
    for (const row of syncStates) {
      for (const [externalId, document] of Object.entries(row.state?.documents ?? {})) {
        if ((document?.status === "failed" || document?.status === "skipped" || document?.status === "retry") && document.lastError?.startsWith("LegalOS:")) saveErrors.set(externalId, document.lastError);
      }
    }
    const linkedIds = new Set(attachedDocuments.map((linked) => linked.document.id));
    const knownManifestDocs = new Set<string>();
    for (const sync of courtSyncs) {
      if (!Array.isArray(sync.documentManifest)) continue;
      for (const raw of sync.documentManifest) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const entry = raw as Record<string, unknown>;
        const externalId = typeof entry.externalId === "string" ? entry.externalId : null;
        const eventExternalId = typeof entry.eventExternalId === "string" ? entry.eventExternalId : null;
        if (!externalId || !eventExternalId) continue;
        const eventId = eventByExternalKey.get(`court:${sync.source}:${eventExternalId}`);
        if (!eventId) continue;
        const id = identity(sync.source, externalId);
        if (knownManifestDocs.has(id)) continue;
        knownManifestDocs.add(id);
        const label = typeof entry.label === "string" ? entry.label : null;
        const saved = stored.get(id);
        if (saved && !saved.deletedAt) {
          if (!linkedIds.has(saved.id)) pushDocument(eventId, { id: saved.id, externalId, label, name: saved.name, mimeType: saved.mimeType, sizeBytes: saved.sizeBytes, status: "captured", error: null });
          continue;
        }
        const errorValue = entry.error && typeof entry.error === "object" && !Array.isArray(entry.error) ? entry.error as Record<string, unknown> : null;
        const message = typeof errorValue?.message === "string" ? errorValue.message : null;
        const code = typeof errorValue?.code === "string" ? errorValue.code : null;
        const saveError = saveErrors.get(externalId) ?? (message?.startsWith("LegalOS:") ? message : null);
        let status: "pending" | "blocked" | "failed" | "save_failed" | "not_available" | "removed";
        let error: string | null = message;
        if (saved) {
          status = "removed";
          error = "Este arquivo foi excluído do LegalOS.";
        } else if (saveError) {
          status = "save_failed";
          error = plainSaveError(saveError);
        } else if (entry.retrievalStatus === "downloaded") {
          status = "save_failed";
          error = "O arquivo foi baixado do tribunal, mas não ficou gravado no LegalOS.";
        } else if (entry.retrievalStatus === "failed" || (entry.retrievalStatus === "not_available" && code === "DOCUMENT_RETRIEVAL_FAILED")) {
          status = "failed";
        } else if (entry.retrievalStatus === "not_available") {
          status = "not_available";
        } else {
          status = code?.startsWith("EXPEDIENTE_") ? "blocked" : "pending";
        }
        pushDocument(eventId, {
          id: null, externalId, label,
          name: typeof entry.fileName === "string" ? entry.fileName : label ?? "Documento do tribunal",
          mimeType: typeof entry.mediaType === "string" ? entry.mediaType : null,
          sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : null,
          status, error,
        });
      }
    }
  }

  return events.map((e) => ({
    ...e,
    authorName: e.createdById ? (names.get(e.createdById) ?? null) : null,
    courtEventNumber: e.externalKey?.startsWith("court:") ? (e.externalKey.split(":").at(-1) ?? null) : null,
    documents: (documentsByEvent.get(e.id) ?? []).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  }));
}

/** Anotação interna (registro humano). Andamentos importados de tribunais só existirão a partir da Fase 4/8. */
export async function addCaseNote(ctx: TenantContext, caseId: string, raw: NoteInput) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const input = noteSchema.parse(raw);
  const occurredAt = input.occurredAt ? new Date(`${input.occurredAt}T12:00:00Z`) : new Date();
  if (occurredAt.getTime() > Date.now() + 86_400_000) throw new ValidationError("A data não pode ser futura.", { occurredAt: ["A data não pode ser futura."] });
  await db.$transaction(async (tx) => {
    await logCaseEvent(tx, ctx, caseId, { source: "INTERNAL", kind: "NOTE", title: input.title || "Anotação", description: input.description, occurredAt });
    await audit({ action: "case.note_add", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, meta: ctx.meta }, tx);
  });
}

