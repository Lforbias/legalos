import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { dateToYmd, isYmd, todayYmd, ymdToDate, diffDays } from "@/lib/dates/ymd";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { alertMark, countdownText, FACT_KINDS, FACT_LABEL, suggestDeadline, type FactKind } from "@/modules/limitation/rules";
import { assertCan, can, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { assertCaseVisible, caseVisibility } from "./case.service";
import { userNames } from "./members";
import { notify, type NotifyInput } from "./notification.service";

/**
 * Relógio da prescrição. Nada aqui calcula direito: só a saída do emprego gera uma SUGESTÃO, e a data que vale é a que
 * um advogado confirma (`deadlines:validate`). O sigilo do processo vale também para o relógio da oportunidade que o originou.
 */

const isDate = z.string().refine(isYmd, "Data inválida.");
export const factSchema = z.object({
  factKind: z.enum(FACT_KINDS),
  factDate: isDate,
  factNote: z.string().trim().max(500, "Máximo de 500 caracteres.").default(""),
});
export const confirmSchema = z.object({ deadline: isDate, basis: z.string().trim().max(500, "Máximo de 500 caracteres.").default("") });
export const closeSchema = z.object({ kind: z.enum(["FILED", "DISMISSED"]), note: z.string().trim().max(500, "Máximo de 500 caracteres.").default("") });

export type LimitationView = {
  id: string; leadId: string | null; caseId: string | null; name: string; factKind: FactKind; factLabel: string; factDate: string; factNote: string | null;
  deadline: string | null; suggestion: string | null; effective: string | null; confirmed: boolean; basis: string | null; confirmedBy: string | null;
  closedKind: string | null; closedNote: string | null; daysLeft: number | null; text: string; href: string;
};

/** Oportunidade com processo sigiloso que a pessoa não vê fica de fora, para o fato não vazar por aqui. */
function visibleLead(ctx: TenantContext): Prisma.LeadWhereInput {
  return {
    deletedAt: null,
    ...(can(ctx, "organization:manage") ? {} : { cases: { none: { deletedAt: null, confidential: true, members: { none: { userId: ctx.userId } } } } }),
  };
}

function visibility(ctx: TenantContext): Prisma.LimitationClockWhereInput {
  const arms: Prisma.LimitationClockWhereInput[] = [];
  if (can(ctx, "crm:read")) arms.push({ lead: visibleLead(ctx) });
  if (can(ctx, "cases:read")) {
    arms.push({ case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } });
    arms.push({ lead: { AND: [visibleLead(ctx), { cases: { some: { AND: [{ deletedAt: null }, caseVisibility(ctx)] } } }] } });
  }
  return { organizationId: ctx.organizationId, ...(arms.length ? { OR: arms } : { id: { in: [] } }) };
}

export type ClockFilter = { leadIds?: string[]; caseIds?: string[]; clientId?: string | null; openOnly?: boolean; skipLost?: boolean };

export async function listClocks(ctx: TenantContext, f: ClockFilter = {}, now = new Date()): Promise<LimitationView[]> {
  const scope: Prisma.LimitationClockWhereInput[] = [];
  if (f.leadIds?.length) scope.push({ leadId: { in: f.leadIds } });
  if (f.caseIds?.length) scope.push({ caseId: { in: f.caseIds } });
  if (f.clientId) scope.push({ lead: { clientId: f.clientId } }, { case: { parties: { some: { clientId: f.clientId, isOurClient: true } } } });
  const asked = f.leadIds !== undefined || f.caseIds !== undefined || f.clientId !== undefined;
  if (asked && !scope.length) return [];
  const rows = await db.limitationClock.findMany({
    where: { AND: [visibility(ctx), ...(scope.length ? [{ OR: scope }] : []), ...(f.openOnly ? [{ closedAt: null }] : []), ...(f.skipLost ? [{ OR: [{ leadId: null }, { lead: { stage: { not: "LOST" as const } } }] }] : [])] },
    orderBy: { factDate: "asc" },
    take: 500,
    include: { lead: { select: { name: true } }, case: { select: { title: true } } },
  });
  const names = await userNames(ctx, rows.map((r) => r.confirmedById));
  const today = todayYmd(ctx.timezone, now);
  const views = rows.map((r): LimitationView => {
    const factDate = dateToYmd(r.factDate);
    const deadline = r.deadline ? dateToYmd(r.deadline) : null;
    const suggestion = suggestDeadline(r.factKind, factDate);
    const effective = deadline ?? suggestion;
    const confirmed = Boolean(r.confirmedAt);
    return {
      id: r.id, leadId: r.leadId, caseId: r.caseId, name: r.lead?.name ?? r.case?.title ?? "", factKind: r.factKind as FactKind,
      factLabel: FACT_LABEL[r.factKind as FactKind] ?? r.factKind, factDate, factNote: r.factNote, deadline, suggestion, effective, confirmed, basis: r.basis,
      confirmedBy: r.confirmedById ? (names.get(r.confirmedById) ?? "ex-membro") : null, closedKind: r.closedKind, closedNote: r.closedNote,
      daysLeft: effective ? diffDays(effective, today) : null, text: countdownText(effective, confirmed, today),
      href: r.caseId ? `/processos/${r.caseId}` : `/crm/${r.leadId}`,
    };
  });
  // sem data primeiro (ninguém está contando), depois o mais apertado
  return views.sort((a, b) => (a.effective ?? "").localeCompare(b.effective ?? ""));
}

/** Para o topo do dia: abertos sem data ou a até 90 dias (inclusive vencidos). Oportunidade perdida não entra. */
export async function urgentClocks(ctx: TenantContext, now = new Date()) {
  const all = await listClocks(ctx, { openOnly: true, skipLost: true }, now);
  return all.filter((c) => c.daysLeft === null || c.daysLeft <= 90);
}

export async function recordFact(ctx: TenantContext, owner: { leadId: string } | { caseId: string } | { clockId: string }, raw: unknown) {
  const input = factSchema.parse(raw);
  if (input.factDate > todayYmd(ctx.timezone)) throw new ValidationError("O fato não pode ter data futura.", { factDate: ["Informe uma data até hoje."] });
  if (input.factKind === "OTHER" && input.factNote.length < 3) throw new ValidationError("Descreva o fato.", { factNote: ["Diga o que aconteceu nessa data."] });
  const data = { factKind: input.factKind, factDate: ymdToDate(input.factDate), factNote: input.factNote || null };
  const existing = "clockId" in owner ? await loadClock(ctx, owner.clockId) : null;
  const leadId = existing ? existing.leadId : "leadId" in owner ? owner.leadId : null;
  const caseId = existing ? existing.caseId : "caseId" in owner ? owner.caseId : null;
  assertCanRecord(ctx, leadId);
  if (!existing) {
    if (leadId) {
      const lead = await db.lead.findFirst({ where: { AND: [{ id: leadId, organizationId: ctx.organizationId }, visibleLead(ctx)] }, select: { id: true } });
      if (!lead) throw new NotFoundError("Oportunidade não encontrada.");
    } else await assertCaseVisible(ctx, caseId!);
  }
  // mudar o fato derruba a confirmação: a data antiga não vale para o fato novo
  const changed = existing && (existing.factKind !== data.factKind || dateToYmd(existing.factDate) !== input.factDate);
  return db.$transaction(async (tx) => {
    const row = existing
      ? await tx.limitationClock.update({ where: { id: existing.id }, data: { ...data, ...(changed ? { deadline: null, basis: null, confirmedAt: null, confirmedById: null } : {}) } })
      : await tx.limitationClock.create({ data: { ...data, organizationId: ctx.organizationId, leadId, caseId, createdById: ctx.userId } });
    await audit({ action: "limitation.record", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "limitation_clock", resourceId: row.id, metadata: { factDate: input.factDate, unconfirmed: Boolean(changed) }, meta: ctx.meta }, tx);
    return row;
  });
}

function assertCanRecord(ctx: TenantContext, leadId: string | null) {
  const ok = can(ctx, "deadlines:validate") || (leadId ? can(ctx, "crm:write") : can(ctx, "deadlines:write"));
  if (!ok) throw new ForbiddenError("Você não tem permissão para anotar o fato do prazo.");
}

async function loadClock(ctx: TenantContext, id: string) {
  const row = await db.limitationClock.findFirst({ where: { AND: [visibility(ctx), { id }] } });
  if (!row) throw new NotFoundError("Prazo para ajuizar não encontrado.");
  if (row.closedAt) throw new ConflictError("Este relógio já foi encerrado.");
  return row;
}

export async function confirmClock(ctx: TenantContext, id: string, raw: unknown) {
  assertCan(ctx, "deadlines:validate");
  const input = confirmSchema.parse(raw);
  const row = await loadClock(ctx, id);
  if (input.deadline < dateToYmd(row.factDate)) throw new ValidationError("A data limite não pode ser anterior ao fato.", { deadline: ["Confira a data."] });
  await db.$transaction(async (tx) => {
    await tx.limitationClock.update({ where: { id }, data: { deadline: ymdToDate(input.deadline), basis: input.basis || null, confirmedAt: new Date(), confirmedById: ctx.userId } });
    await audit({ action: "limitation.confirm", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "limitation_clock", resourceId: id, metadata: { deadline: input.deadline }, meta: ctx.meta }, tx);
  });
}

export async function closeClock(ctx: TenantContext, id: string, raw: unknown) {
  assertCan(ctx, "deadlines:validate");
  const input = closeSchema.parse(raw);
  if (input.kind === "DISMISSED" && input.note.length < 3) throw new ValidationError("Diga por que não se aplica.", { note: ["Informe o motivo."] });
  await loadClock(ctx, id);
  await db.$transaction(async (tx) => {
    await tx.limitationClock.update({ where: { id }, data: { closedKind: input.kind, closedNote: input.note || null, closedAt: new Date(), closedById: ctx.userId } });
    await audit({ action: "limitation.close", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "limitation_clock", resourceId: id, metadata: { kind: input.kind }, meta: ctx.meta }, tx);
  });
}

/** Avisos a 90, 60, 30 e 7 dias (e depois de vencido) para quem cuida do caso. Só dentro do sistema; idempotente. */
export async function syncLimitationAlerts(ctx: TenantContext, now = new Date()): Promise<number> {
  const mine = await db.limitationClock.findMany({
    where: {
      AND: [visibility(ctx), { closedAt: null }, { OR: [
        { createdById: ctx.userId }, { confirmedById: ctx.userId }, { lead: { ownerId: ctx.userId } },
        { case: { members: { some: { userId: ctx.userId, role: "RESPONSIBLE" } } } },
        { lead: { cases: { some: { deletedAt: null, members: { some: { userId: ctx.userId, role: "RESPONSIBLE" } } } } } },
      ] }],
    },
    select: { id: true },
  });
  if (!mine.length) return 0;
  const ids = new Set(mine.map((m) => m.id));
  const today = todayYmd(ctx.timezone, now);
  const base = { organizationId: ctx.organizationId, userId: ctx.userId };
  const out: NotifyInput[] = [];
  for (const c of await listClocks(ctx, { openOnly: true, skipLost: true }, now)) {
    const mark = ids.has(c.id) && c.effective ? alertMark(c.effective, today) : null;
    if (!mark) continue;
    out.push({ ...base, kind: `limitation.${mark}`, title: `${c.text}: ${c.name}`, body: c.confirmed ? c.factLabel : "Data ainda não confirmada por advogado.", link: c.href, dedupeKey: `limitation:${c.id}:${c.effective}:${mark}` });
  }
  return notify(out);
}
