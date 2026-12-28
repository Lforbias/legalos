"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertCan } from "@/server/context";
import { ConflictError, ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { createEvent } from "@/server/services/agenda.service";
import { addCaseNote } from "@/server/services/case.service";
import { addCentralNoticeNote, centralNoticeCase, closeCentralNotices, linkTreatmentToNotice, openDeadlineFromNotice } from "@/server/services/central-judicial.service";
import { createDeadline, validateDeadline } from "@/server/services/deadline.service";
import { createTask } from "@/server/services/task.service";

const s = (max: number) => z.string().trim().max(max).default("");
const treatmentSchema = z.discriminatedUnion("tipo", [
  z.object({ tipo: z.literal("prazo"), validate: z.boolean().default(false), conclude: z.boolean().default(false), title: s(200), kind: s(80), startDate: s(10), days: s(4), countType: z.enum(["", "BUSINESS", "CALENDAR"]).default(""), dueDate: s(10), internalDueDate: s(10), responsibleId: s(36), notes: s(2000), calculationNote: s(2000) }),
  z.object({ tipo: z.literal("tarefa"), title: s(200), description: s(4000), dueDate: s(10), assigneeId: s(36), priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).default("NORMAL") }),
  z.object({ tipo: z.enum(["audiencia", "evento"]), title: s(200), date: s(10), allDay: z.boolean().default(false), startTime: s(5), endTime: s(5), location: s(200), description: s(2000), assigneeId: s(36) }),
  z.object({ tipo: z.literal("historico"), title: s(120), description: s(4000), occurredAt: s(10) }),
  z.object({ tipo: z.literal("comentario"), body: s(4000) }),
]);
export type TreatmentInput = z.input<typeof treatmentSchema>;

/** Cria um tratamento a partir da publicação: prazo, tarefa, audiência, evento, histórico manual no processo ou comentário. */
export async function addTreatmentAction(noticeId: string, raw: TreatmentInput): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const id = parse(uuidSchema, noticeId);
    const t = parse(treatmentSchema, raw);
    const caseId = await centralNoticeCase(ctx, id);
    const needCase = () => { if (!caseId) throw new ValidationError("Vincule a publicação a um processo antes de criar este tratamento."); return caseId; };
    if (t.tipo === "prazo") {
      // mudar a data e salvar de novo criava um segundo prazo igual: a correção é no prazo que já existe
      const twin = await openDeadlineFromNotice(ctx, id, t.title);
      if (twin) throw new ConflictError(`Esta publicação já gerou o prazo “${twin.title}”. Para mudar a data, edite esse prazo.`);
      if (t.validate) assertCan(ctx, "deadlines:validate");
      const d = await createDeadline(ctx, { caseId: needCase(), title: t.title, kind: t.kind, startDate: t.startDate, days: t.days, countType: t.countType, dueDate: t.dueDate, internalDueDate: t.internalDueDate, responsibleId: t.responsibleId, notes: t.notes, calculationNote: t.calculationNote });
      await linkTreatmentToNotice(ctx, id, "deadline", d.id);
      // "Salvar e validar" é o clique de quem tem a permissão: a validação continua sendo humana
      if (t.validate) await validateDeadline(ctx, d.id);
      // publicação tratada no mesmo clique; já encerrada (segundo prazo dela) não é erro
      if (t.conclude) {
        await closeCentralNotices(ctx, [id], "tratar").catch((e) => { if (!(e instanceof ConflictError)) throw e; });
        revalidatePath("/escritorio/juridico/publicacoes");
      }
      revalidatePath("/prazos");
    } else if (t.tipo === "tarefa") {
      const task = await createTask(ctx, { title: t.title, description: t.description, status: "TODO", priority: t.priority, dueDate: t.dueDate, assigneeId: t.assigneeId, caseId: caseId ?? "", clientId: "" });
      await linkTreatmentToNotice(ctx, id, "task", task.id);
    } else if (t.tipo === "audiencia" || t.tipo === "evento") {
      const e = await createEvent(ctx, { title: t.title, kind: t.tipo === "audiencia" ? "HEARING" : "OTHER", date: t.date, allDay: t.allDay, startTime: t.startTime, endTime: t.endTime, location: t.location, description: t.description, caseId: caseId ?? "", clientId: "", assigneeId: t.assigneeId });
      await linkTreatmentToNotice(ctx, id, "event", e.id);
    } else if (t.tipo === "historico") {
      await addCaseNote(ctx, needCase(), { title: t.title, description: t.description, occurredAt: t.occurredAt });
    } else if (t.tipo === "comentario") {
      await addCentralNoticeNote(ctx, id, t.body);
    }
    revalidatePath(`/escritorio/juridico/publicacoes/${id}`);
    if (caseId) revalidatePath(`/processos/${caseId}`);
    return undefined;
  });
}

export async function draftFromNoticeAction(noticeId: string): Promise<ActionState<{ decided: string; todo: string; minuta: string; caseId: string; sources: { decisions: string[]; model: string | null } }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const { draftFromNotice } = await import("@/server/services/notice-draft.service");
    const r = await draftFromNotice(ctx, parse(uuidSchema, noticeId));
    return { decided: r.decided, todo: r.todo, minuta: r.minuta, caseId: r.caseId, sources: r.sources };
  });
}
