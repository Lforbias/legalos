import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { formatYmd, todayYmd } from "@/lib/dates/ymd";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { audit } from "./audit.service";
import { logCaseEvent } from "./case.service";
import { userNames } from "./members";
import { notify } from "./notification.service";
import { recordTaskEvent } from "./task-event";

/**
 * Passagem de carteira: processos (como responsável), prazos e tarefas em aberto de uma pessoa,
 * repassados em bloco ou item a item. Exige `members:manage` e `organization:manage`: quem repassa
 * precisa enxergar também os processos sigilosos, senão sobraria item órfão sem ninguém saber.
 */

const OPEN_DEADLINE = ["DRAFT", "VALIDATED"] as ("DRAFT" | "VALIDATED")[];
const OPEN_TASK = ["TODO", "IN_PROGRESS", "WAITING"] as ("TODO" | "IN_PROGRESS" | "WAITING")[];
const CLOSED_EVENT = ["DONE", "CANCELED"] as ("DONE" | "CANCELED")[];
const CLOSED_NOTICE = ["PROCESSED", "DISCARDED"] as ("PROCESSED" | "DISCARDED")[];
const TYPES = ["case", "deadline", "task", "event", "notice"] as const;
type ItemType = (typeof TYPES)[number];
const NEEDS: Record<ItemType, string> = { case: "cases:read", deadline: "deadlines:read", task: "tasks:read", event: "deadlines:read", notice: "cases:read" };

export const handoffSchema = z
  .object({
    membershipId: z.uuid(),
    kind: z.enum(["DEPARTURE", "VACATION"]),
    returnOn: z.iso.date().nullish(),
    grantConfidential: z.boolean().default(false),
    items: z.array(z.object({ type: z.enum(TYPES), id: z.uuid(), toUserId: z.uuid() })).min(1, "Escolha para quem vai ao menos um item.").max(2000),
  });

export type HandoffInput = z.input<typeof handoffSchema>;

type Moved = {
  type: ItemType;
  id: string;
  caseId: string | null;
  toUserId: string;
  /** A passagem criou o vínculo do substituto com o processo (desfeito na volta). */
  addedMember?: boolean;
  /** Prazo sem responsável que era de quem o cadastrou. */
  wasUnassigned?: boolean;
  /** O dono anterior na cadeia já retomou o item: esta passagem não o devolve mais. */
  reclaimed?: boolean;
};

function assertAllowed(ctx: TenantContext) {
  assertCan(ctx, "members:manage");
  assertCan(ctx, "organization:manage");
}

const deadlineHolder = (userId: string): Prisma.DeadlineWhereInput => ({ OR: [{ responsibleId: userId }, { responsibleId: null, createdById: userId }] });

/** O que está em aberto com a pessoa neste escritório. Sem filtro de sigilo: só chamar após `assertAllowed` ou para contar. */
async function pendingOf(client: Tx | typeof db, organizationId: string, userId: string) {
  const caseSelect = { select: { id: true, title: true, number: true, confidential: true } } as const;
  const liveCase: { OR: ({ caseId: null } | { case: { deletedAt: null } })[] } = { OR: [{ caseId: null }, { case: { deletedAt: null } }] };
  const now = new Date();
  const [cases, deadlines, tasks, events, notices] = await Promise.all([
    client.case.findMany({
      where: { organizationId, deletedAt: null, archivedAt: null, status: { notIn: ["ARCHIVED", "CLOSED"] }, members: { some: { userId, role: "RESPONSIBLE" } } },
      orderBy: { title: "asc" },
      ...caseSelect,
    }),
    client.deadline.findMany({
      where: { organizationId, status: { in: OPEN_DEADLINE }, case: { deletedAt: null }, ...deadlineHolder(userId) },
      orderBy: { dueDate: "asc" },
      select: { id: true, title: true, dueDate: true, responsibleId: true, case: caseSelect },
    }),
    client.task.findMany({
      where: { organizationId, deletedAt: null, assigneeId: userId, status: { in: OPEN_TASK }, OR: [{ caseId: null }, { case: { deletedAt: null } }] },
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { title: "asc" }],
      select: { id: true, title: true, dueDate: true, case: caseSelect },
    }),
    client.agendaEvent.findMany({
      where: {
        organizationId, deletedAt: null, assigneeId: userId, status: { notIn: CLOSED_EVENT },
        // futuros ou em andamento; o de dia inteiro vale até o fim do dia
        AND: [liveCase, { OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }, { allDay: true, startsAt: { gte: new Date(now.getTime() - 86_400_000) } }] }],
      },
      orderBy: { startsAt: "asc" },
      select: { id: true, title: true, startsAt: true, case: caseSelect },
    }),
    client.courtNotice.findMany({
      where: { organizationId, deletedAt: null, duplicateOfId: null, assigneeId: userId, status: { notIn: CLOSED_NOTICE }, AND: [liveCase] },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, receivedAt: true, case: caseSelect },
    }),
  ]);
  return { cases, deadlines, tasks, events, notices };
}

export async function countPending(client: Tx | typeof db, organizationId: string, userId: string): Promise<number> {
  const p = await pendingOf(client, organizationId, userId);
  return p.cases.length + p.deadlines.length + p.tasks.length + p.events.length + p.notices.length;
}

async function loadMember(ctx: TenantContext, membershipId: string) {
  const m = await db.membership.findFirst({
    where: { id: membershipId, organizationId: ctx.organizationId },
    select: { id: true, userId: true, status: true, user: { select: { name: true } } },
  });
  if (!m) throw new NotFoundError("Membro não encontrado.");
  return m;
}

export async function handoffOverview(ctx: TenantContext, membershipId: string) {
  assertAllowed(ctx);
  const member = await loadMember(ctx, membershipId);
  const [pending, others, records] = await Promise.all([
    pendingOf(db, ctx.organizationId, member.userId),
    db.membership.findMany({
      where: { organizationId: ctx.organizationId, status: "ACTIVE", userId: { not: member.userId }, user: { disabledAt: null } },
      select: { user: { select: { id: true, name: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    db.careHandoff.findMany({ where: { organizationId: ctx.organizationId, fromUserId: member.userId }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const moved = records.map((r) => r.items as unknown as Moved[]);
  const names = await userNames(ctx, [...records.map((r) => r.createdById), ...moved.flat().map((i) => i.toUserId)]);
  const today = todayYmd(ctx.timezone);
  return {
    member,
    ...pending,
    substitutes: others.map((o) => o.user),
    history: records.map((r, i) => {
      const returnOn = r.returnOn?.toISOString().slice(0, 10) ?? null;
      return {
        id: r.id,
        kind: r.kind as "DEPARTURE" | "VACATION",
        createdAt: r.createdAt,
        returnOn,
        returnedAt: r.returnedAt,
        overdue: !r.returnedAt && !!returnOn && returnOn <= today,
        by: names.get(r.createdById) ?? "—",
        to: [...new Set(moved[i]!.map((x) => names.get(x.toUserId) ?? "—"))],
        count: moved[i]!.length,
      };
    }),
  };
}

/** Férias ainda sem devolução, para lembrar na tela da equipe. */
export async function openVacations(ctx: TenantContext) {
  assertAllowed(ctx);
  const rows = await db.careHandoff.findMany({
    where: { organizationId: ctx.organizationId, kind: "VACATION", returnedAt: null },
    orderBy: { returnOn: "asc" },
    select: { id: true, fromUserId: true, returnOn: true },
  });
  const members = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, userId: { in: rows.map((r) => r.fromUserId) } },
    select: { id: true, userId: true, user: { select: { name: true } } },
  });
  const today = todayYmd(ctx.timezone);
  return rows.flatMap((r) => {
    const m = members.find((x) => x.userId === r.fromUserId);
    const returnOn = r.returnOn!.toISOString().slice(0, 10);
    return m ? [{ id: r.id, membershipId: m.id, name: m.user.name, returnOn, overdue: returnOn <= today }] : [];
  });
}

export async function transferCare(ctx: TenantContext, raw: HandoffInput) {
  assertAllowed(ctx);
  const input = handoffSchema.parse(raw);
  const member = await loadMember(ctx, input.membershipId);
  const from = member.userId;
  if (input.kind === "VACATION" && (!input.returnOn || input.returnOn <= todayYmd(ctx.timezone))) {
    throw new ValidationError("Informe a data de volta (a partir de amanhã).", { returnOn: ["Informe a data de volta."] });
  }

  const targetIds = [...new Set(input.items.map((i) => i.toUserId))];
  if (targetIds.includes(from)) throw new ValidationError("Escolha outra pessoa como substituto.");
  const targets = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, userId: { in: targetIds }, status: "ACTIVE", user: { disabledAt: null } },
    select: { userId: true, user: { select: { name: true } }, role: { select: { permissions: true } } },
  });
  if (targets.length !== targetIds.length) throw new ValidationError("O substituto precisa ser um membro ativo do escritório.");
  const target = new Map(targets.map((t) => [t.userId, t]));
  for (const i of input.items) {
    const t = target.get(i.toUserId)!;
    if (!t.role.permissions.includes(NEEDS[i.type])) throw new ValidationError(`O perfil de ${t.user.name} não dá acesso a este tipo de item.`);
  }
  const fromName = member.user.name;

  const result = await db.$transaction(
    async (tx) => {
      const pending = await pendingOf(tx, ctx.organizationId, from);
      const kases = {
        case: new Map(pending.cases.map((c) => [c.id, { case: c, unassigned: false }])),
        deadline: new Map(pending.deadlines.map((d) => [d.id, { case: d.case, unassigned: d.responsibleId === null }])),
        task: new Map(pending.tasks.map((t) => [t.id, { case: t.case, unassigned: false }])),
        event: new Map(pending.events.map((e) => [e.id, { case: e.case, unassigned: false }])),
        notice: new Map(pending.notices.map((n) => [n.id, { case: n.case, unassigned: false }])),
      };
      const moved: Moved[] = [];
      const seen = new Set<string>();
      for (const item of input.items) {
        const key = `${item.type}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const found = kases[item.type].get(item.id);
        if (!found) throw new ConflictError("Um dos itens não está mais com esta pessoa. Atualize a página e tente de novo.");
        const t = target.get(item.toUserId)!;
        const kase = found.case;
        const link = kase ? await tx.caseMember.findUnique({ where: { caseId_userId: { caseId: kase.id, userId: item.toUserId } }, select: { id: true } }) : null;
        const needsGrant = !!kase?.confidential && !link && !t.role.permissions.includes("organization:manage");
        if (needsGrant && !input.grantConfidential) {
          throw new ValidationError(`${t.user.name} não tem acesso a um processo sigiloso desta lista. Marque a autorização de acesso ou escolha outra pessoa.`);
        }
        const entry: Moved = { type: item.type, id: item.id, caseId: kase?.id ?? null, toUserId: item.toUserId };

        if (item.type === "case") {
          await tx.caseMember.updateMany({ where: { caseId: item.id, organizationId: ctx.organizationId, userId: from, role: "RESPONSIBLE" }, data: { role: "COLLABORATOR" } });
          await tx.caseMember.upsert({
            where: { caseId_userId: { caseId: item.id, userId: item.toUserId } },
            create: { caseId: item.id, userId: item.toUserId, organizationId: ctx.organizationId, role: "RESPONSIBLE" },
            update: { role: "RESPONSIBLE" },
          });
          entry.addedMember = !link;
          await logCaseEvent(tx, ctx, item.id, { kind: "RESPONSIBLE_CHANGED", title: `Passagem de carteira: responsável passou de ${fromName} para ${t.user.name}` });
        } else {
          if (needsGrant) {
            await tx.caseMember.create({ data: { caseId: kase!.id, userId: item.toUserId, organizationId: ctx.organizationId, role: "COLLABORATOR" } });
            entry.addedMember = true;
          }
          if (item.type === "deadline") {
            entry.wasUnassigned = found.unassigned;
            await tx.deadline.updateMany({ where: { id: item.id, organizationId: ctx.organizationId }, data: { responsibleId: item.toUserId } });
            await logCaseEvent(tx, ctx, kase!.id, { kind: "DEADLINE_REASSIGNED", title: `Passagem de carteira: prazo passou de ${fromName} para ${t.user.name}` });
          } else if (item.type === "event") {
            await tx.agendaEvent.updateMany({ where: { id: item.id, organizationId: ctx.organizationId }, data: { assigneeId: item.toUserId } });
            if (kase) await logCaseEvent(tx, ctx, kase.id, { kind: "RESPONSIBLE_CHANGED", title: `Passagem de carteira: compromisso passou de ${fromName} para ${t.user.name}` });
          } else if (item.type === "notice") {
            await tx.courtNotice.updateMany({ where: { id: item.id, organizationId: ctx.organizationId }, data: { assigneeId: item.toUserId } });
            await tx.noticeEvent.create({ data: { organizationId: ctx.organizationId, noticeId: item.id, kind: "STATUS", actorId: ctx.userId, data: { action: "handoff", from, to: item.toUserId } } });
          } else {
            await tx.task.updateMany({ where: { id: item.id, organizationId: ctx.organizationId }, data: { assigneeId: item.toUserId } });
            await recordTaskEvent(tx, ctx, item.id, "UPDATED", `Passagem de carteira: ${fromName} → ${t.user.name}`);
          }
        }
        moved.push(entry);
      }

      const record = await tx.careHandoff.create({
        data: {
          organizationId: ctx.organizationId,
          fromUserId: from,
          kind: input.kind,
          returnOn: input.kind === "VACATION" ? new Date(`${input.returnOn}T00:00:00Z`) : null,
          items: moved as unknown as Prisma.InputJsonValue,
          createdById: ctx.userId,
        },
      });
      await audit(
        {
          action: "member.handoff",
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          resourceType: "membership",
          resourceId: member.id,
          metadata: { handoffId: record.id, targetUserId: from, kind: input.kind, returnOn: input.returnOn ?? null, items: moved.map((m) => ({ type: m.type, id: m.id, to: m.toUserId, grantedAccess: m.addedMember ?? false })) },
          meta: ctx.meta,
        },
        tx,
      );
      return { handoffId: record.id, moved, remaining: (await countPending(tx, ctx.organizationId, from)) };
    },
    { timeout: 60_000 },
  );

  // um aviso por substituto, sem título de processo (sigilo)
  const until = input.kind === "VACATION" ? ` até a volta em ${formatYmd(input.returnOn!)}` : "";
  await notify(
    targetIds.filter((id) => id !== ctx.userId).map((userId) => ({
      organizationId: ctx.organizationId,
      userId,
      kind: "member.handoff",
      title: `Carteira de ${fromName} passada para você`,
      body: `${result.moved.filter((m) => m.toUserId === userId).length} item(ns) agora são seus${until}.`,
      link: "/tarefas",
      dedupeKey: `handoff:${result.handoffId}:${userId}`,
    })),
  );
  return { moved: result.moved.length, remaining: result.remaining };
}

/** Volta das férias: devolve só o que continua aberto e com o substituto; o que já foi feito ou repassado fica. */
export async function returnCare(ctx: TenantContext, handoffId: string) {
  assertAllowed(ctx);
  const record = await db.careHandoff.findFirst({ where: { id: handoffId, organizationId: ctx.organizationId, kind: "VACATION" } });
  if (!record) throw new NotFoundError("Passagem não encontrada.");
  const from = record.fromUserId;
  const member = await db.membership.findFirst({ where: { organizationId: ctx.organizationId, userId: from, status: "ACTIVE" }, select: { id: true, user: { select: { name: true } } } });
  if (!member) throw new ConflictError("A pessoa não está ativa no escritório. Reative o acesso antes de devolver a carteira.");
  const items = record.items as unknown as Moved[];

  return db.$transaction(
    async (tx) => {
      const claimed = await tx.careHandoff.updateMany({ where: { id: record.id, organizationId: ctx.organizationId, returnedAt: null }, data: { returnedAt: new Date() } });
      if (!claimed.count) throw new ConflictError("Esta carteira já foi devolvida.");
      // passagens ainda abertas: o substituto pode ter saído de férias (ou do escritório) e passado os itens adiante
      const open = (await tx.careHandoff.findMany({ where: { organizationId: ctx.organizationId, returnedAt: null, id: { not: record.id } }, orderBy: { createdAt: "asc" } })).map((r) => ({ id: r.id, from: r.fromUserId, createdAt: r.createdAt, items: r.items as unknown as Moved[], dirty: false }));
      const same = (a: Moved, b: Moved) => a.type === b.type && a.id === b.id && !a.reclaimed;
      const chainOf = (i: Moved) => {
        const hops: { rec: (typeof open)[number]; entry: Moved }[] = [];
        let holder = i.toUserId;
        let after = record.createdAt;
        for (;;) {
          const rec = open.find((r) => r.from === holder && r.createdAt >= after && !hops.some((h) => h.rec === r) && r.items.some((x) => same(x, i)));
          if (!rec) return hops;
          const entry = rec.items.find((x) => same(x, i))!;
          hops.push({ rec, entry });
          holder = entry.toUserId;
          after = rec.createdAt;
        }
      };

      const giveBack = async (i: Moved, holder: string): Promise<boolean> => {
        if (i.type === "case") {
          const where = { caseId: i.id, organizationId: ctx.organizationId, userId: holder, role: "RESPONSIBLE" as const, case: { deletedAt: null } };
          if (!(await tx.caseMember.count({ where }))) return false;
          await tx.caseMember.updateMany({ where, data: { role: "COLLABORATOR" } });
          await tx.caseMember.upsert({
            where: { caseId_userId: { caseId: i.id, userId: from } },
            create: { caseId: i.id, userId: from, organizationId: ctx.organizationId, role: "RESPONSIBLE" },
            update: { role: "RESPONSIBLE" },
          });
          await logCaseEvent(tx, ctx, i.id, { kind: "RESPONSIBLE_CHANGED", title: `Volta de férias: ${member.user.name} reassumiu o processo` });
          return true;
        }
        const scope = { id: i.id, organizationId: ctx.organizationId };
        if (i.type === "deadline") {
          const r = await tx.deadline.updateMany({ where: { ...scope, responsibleId: holder, status: { in: OPEN_DEADLINE } }, data: { responsibleId: i.wasUnassigned ? null : from } });
          if (r.count) await logCaseEvent(tx, ctx, i.caseId!, { kind: "DEADLINE_REASSIGNED", title: `Volta de férias: prazo devolvido a ${member.user.name}` });
          return r.count > 0;
        }
        if (i.type === "event") {
          const r = await tx.agendaEvent.updateMany({ where: { ...scope, assigneeId: holder, deletedAt: null, status: { notIn: CLOSED_EVENT } }, data: { assigneeId: from } });
          if (r.count && i.caseId) await logCaseEvent(tx, ctx, i.caseId, { kind: "RESPONSIBLE_CHANGED", title: `Volta de férias: compromisso devolvido a ${member.user.name}` });
          return r.count > 0;
        }
        if (i.type === "notice") {
          const r = await tx.courtNotice.updateMany({ where: { ...scope, assigneeId: holder, deletedAt: null, status: { notIn: CLOSED_NOTICE } }, data: { assigneeId: from } });
          if (r.count) await tx.noticeEvent.create({ data: { organizationId: ctx.organizationId, noticeId: i.id, kind: "STATUS", actorId: ctx.userId, data: { action: "handoff_return", from: holder, to: from } } });
          return r.count > 0;
        }
        const r = await tx.task.updateMany({ where: { ...scope, assigneeId: holder, deletedAt: null, status: { in: OPEN_TASK } }, data: { assigneeId: from } });
        if (r.count) await recordTaskEvent(tx, ctx, i.id, "UPDATED", `Volta de férias: devolvida a ${member.user.name}`);
        return r.count > 0;
      };

      const back: { type: ItemType; id: string }[] = [];
      const links: Moved[] = [];
      for (const i of items) {
        if (i.reclaimed) continue;
        links.push(i);
        let done = await giveBack(i, i.toUserId);
        if (!done) {
          const hops = chainOf(i);
          const last = hops.at(-1)?.entry;
          if (last && last.toUserId !== from) {
            done = await giveBack(i, last.toUserId);
            // quem passou adiante um item que só tinha por cobertura não o recebe de volta depois
            if (done) {
              for (const h of hops) { h.entry.reclaimed = true; h.rec.dirty = true; links.push(h.entry); }
            }
          }
        }
        if (done) back.push({ type: i.type, id: i.id });
      }
      for (const r of open.filter((r) => r.dirty)) {
        await tx.careHandoff.updateMany({ where: { id: r.id, organizationId: ctx.organizationId }, data: { items: r.items as unknown as Prisma.InputJsonValue } });
      }
      // desfaz o acesso que as passagens criaram, salvo se o substituto ainda tiver algo em aberto no processo
      for (const i of links) {
        if (!i.addedMember || !i.caseId) continue;
        const inCase = { organizationId: ctx.organizationId, caseId: i.caseId };
        const counts = await Promise.all([
          tx.deadline.count({ where: { ...inCase, status: { in: OPEN_DEADLINE }, ...deadlineHolder(i.toUserId) } }),
          tx.task.count({ where: { ...inCase, deletedAt: null, status: { in: OPEN_TASK }, assigneeId: i.toUserId } }),
          tx.agendaEvent.count({ where: { ...inCase, deletedAt: null, status: { notIn: CLOSED_EVENT }, assigneeId: i.toUserId } }),
          tx.courtNotice.count({ where: { ...inCase, deletedAt: null, status: { notIn: CLOSED_NOTICE }, assigneeId: i.toUserId } }),
        ]);
        if (counts.every((n) => !n)) await tx.caseMember.deleteMany({ where: { ...inCase, userId: i.toUserId, role: "COLLABORATOR" } });
      }
      await audit(
        { action: "member.handoff_return", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "membership", resourceId: member.id, metadata: { handoffId: record.id, targetUserId: from, items: back }, meta: ctx.meta },
        tx,
      );
      return { returned: back.length, kept: items.length - back.length };
    },
    { timeout: 60_000 },
  );
}
