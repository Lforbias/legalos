import { beforeAll, describe, expect, it } from "vitest";
import { personTasksHref, personWeekDeadlinesHref, tasksHref } from "@/lib/agenda-links";
import { addDays, todayYmd } from "@/lib/dates/ymd";
import { listActivities, type ActivityType } from "@/server/services/activity.service";
import { createCase } from "@/server/services/case.service";
import { createDeadline } from "@/server/services/deadline.service";
import { getIndicators } from "@/server/services/insights.service";
import { getOfficeOverview } from "@/server/services/office-overview.service";
import { createTask } from "@/server/services/task.service";
import { addMember, makeOrgWithOwner } from "./helpers";

const caseBase = { number: "", legacyNumber: "", title: "Caso", area: "", court: "", courtUnit: "", courtState: "", subject: "", claimValue: "", status: "ACTIVE" as const, phase: "", distributedAt: "", confidential: false, notes: "", responsibleId: "", clientId: "", clientRole: "PLAINTIFF" as const };

/** Reproduz o que a Agenda consulta com os parâmetros do endereço (lista "a concluir"). */
async function listed(ctx: Parameters<typeof listActivities>[0], href: string) {
  const p = new URL(href, "http://x").searchParams;
  const base = { types: [p.get("tipos") as ActivityType], status: "open" as const, assigneeId: p.get("responsavel") ?? undefined };
  if (p.get("periodo") !== "todos") return (await listActivities(ctx, { ...base, from: p.get("data")!, to: p.get("ate")! })).total;
  if (p.get("ate")) return (await listActivities(ctx, { ...base, to: p.get("ate")! })).total; // só o que venceu
  return (await listActivities(ctx, base)).total;
}

describe("o número do cartão bate com a lista que ele abre", () => {
  let A: Awaited<ReturnType<typeof makeOrgWithOwner>>;
  let other = "";

  beforeAll(async () => {
    A = await makeOrgWithOwner("num");
    other = (await addMember(A.org.id, "ADMIN", "colega")).user.id;
    const today = todayYmd(A.ctx.timezone);
    const caseId = (await createCase(A.ctx, caseBase)).id;
    for (const assigneeId of [A.owner.id, A.owner.id, other]) {
      for (const offset of [-3, 0, 7, 20]) {
        const dueDate = addDays(today, offset);
        await createTask(A.ctx, { title: "Tarefa", description: "", status: "TODO", priority: "NORMAL", dueDate, assigneeId, caseId: "", clientId: "" });
        await createDeadline(A.ctx, { title: "Prazo", caseId, kind: "", startDate: "", days: "", countType: "", dueDate, internalDueDate: "", responsibleId: assigneeId, notes: "", calculationNote: "" });
      }
    }
    await createTask(A.ctx, { title: "Sem data", description: "", status: "TODO", priority: "NORMAL", dueDate: "", assigneeId: other, caseId: "", clientId: "" });
  });

  it("Lobby: minhas tarefas e meus prazos em 7 dias", async () => {
    const ind = await getIndicators(A.ctx);
    expect(ind.mine.tasksOpen).toBe(8);
    expect(await listed(A.ctx, personTasksHref(A.owner.id))).toBe(ind.mine.tasksOpen);
    expect(ind.mine.deadlinesNext7).toBe(4);
    expect(await listed(A.ctx, personWeekDeadlinesHref(A.owner.id, ind.today))).toBe(ind.mine.deadlinesNext7);
  });

  it("Resumo: cada pessoa da distribuição e as atrasadas", async () => {
    const o = await getOfficeOverview(A.ctx);
    for (const person of o.team!) expect(await listed(A.ctx, tasksHref({ responsavel: person.id }, o.today))).toBe(person.open);
    expect(await listed(A.ctx, tasksHref({ atrasadas: "1" }, o.today))).toBe(o.tasks!.overdue);
  });
});
