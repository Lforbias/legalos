import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db/client";
import { addDays, dateToYmd, todayYmd, ymdToDate } from "@/lib/dates/ymd";
import { can, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";
import { userNames } from "./members";
import { taskVisibility } from "./task.service";

export type FirstThing = {
  kind: "deadline" | "task";
  id: string;
  title: string;
  sub: string;
  due: string;
  /** Prazo: só o validado pode ser cumprido (rascunho espera validação na tela do prazo). */
  canComplete: boolean;
  /** Só tarefa: prazo legal nunca é adiado por aqui. */
  canPostpone: boolean;
  previousStatus: string | null;
};

/**
 * "O que fazer primeiro": prazos vencidos ou dos próximos 7 dias e as minhas tarefas atrasadas ou de hoje, do mais
 * antigo ao mais novo (prazo antes de tarefa no mesmo dia). `mine` limita os prazos aos que estão comigo.
 * Devolve `null` para quem não vê nem prazos nem tarefas.
 */
export async function listFirstThings(ctx: TenantContext, opts: { mine?: boolean; limit?: number } = {}): Promise<FirstThing[] | null> {
  const canDeadlines = can(ctx, "deadlines:read");
  const canTasks = can(ctx, "tasks:read");
  if (!canDeadlines && !canTasks) return null;
  const limit = opts.limit ?? 5;
  const today = todayYmd(ctx.timezone);
  const org = ctx.organizationId;
  const deadlineWhere: Prisma.DeadlineWhereInput = {
    organizationId: org,
    case: { AND: [{ deletedAt: null }, caseVisibility(ctx)] },
    status: { in: ["DRAFT", "VALIDATED"] },
    dueDate: { lt: ymdToDate(addDays(today, 7)) },
    ...(opts.mine ? { responsibleId: ctx.userId } : {}),
  };
  const [deadlines, tasks] = await Promise.all([
    canDeadlines ? db.deadline.findMany({ where: deadlineWhere, orderBy: [{ dueDate: "asc" }, { id: "asc" }], take: limit, select: { id: true, title: true, dueDate: true, status: true, responsibleId: true, case: { select: { title: true } } } }) : [],
    canTasks
      ? db.task.findMany({
          where: { AND: [{ organizationId: org, deletedAt: null, assigneeId: ctx.userId, status: { in: ["TODO", "IN_PROGRESS", "WAITING"] }, dueDate: { lte: ymdToDate(today) } }, taskVisibility(ctx)] },
          orderBy: [{ dueDate: "asc" }, { id: "asc" }],
          take: limit,
          select: { id: true, title: true, dueDate: true, status: true, stageId: true, case: { select: { title: true } } },
        })
      : [],
  ]);
  const names = await userNames(ctx, deadlines.map((d) => d.responsibleId));
  const items: FirstThing[] = [
    ...deadlines.map((d) => ({
      kind: "deadline" as const,
      id: d.id,
      title: d.title,
      sub: `Prazo${d.status === "DRAFT" ? " a validar" : ""} · ${d.case.title} · ${d.responsibleId ? (names.get(d.responsibleId) ?? "Sem responsável") : "Sem responsável"}`,
      due: dateToYmd(d.dueDate),
      canComplete: d.status === "VALIDATED" && can(ctx, "deadlines:write"),
      canPostpone: false,
      previousStatus: null,
    })),
    ...tasks.map((t) => ({
      kind: "task" as const,
      id: t.id,
      title: t.title,
      sub: `Tarefa${t.case ? ` · ${t.case.title}` : ""}`,
      due: dateToYmd(t.dueDate!),
      // tarefa em etapa de quadro se conclui no quadro: concluir por aqui apagaria a etapa e o desfazer não a traria de volta
      canComplete: !t.stageId && can(ctx, "tasks:write"),
      canPostpone: can(ctx, "tasks:write"),
      previousStatus: t.status,
    })),
  ];
  return items.sort((a, b) => a.due.localeCompare(b.due) || a.kind.localeCompare(b.kind)).slice(0, limit);
}
