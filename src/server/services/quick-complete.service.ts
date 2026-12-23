import { db } from "@/lib/db/client";
import { ConflictError } from "@/lib/permissions/check";
import type { TenantContext } from "@/server/context";
import { changeEventStatus, getEvent } from "./agenda.service";
import { changeTaskStatus, getTask } from "./task.service";
import { setTaskStage } from "./task-stage.service";

export type Completion = { kind: "TASK" | "EVENT"; id: string; status: "TODO" | "IN_PROGRESS" | "WAITING"; stageId: string | null };

/** Conclui pelo mesmo caminho das fichas (permissão, histórico e auditoria) e guarda como estava. */
export async function completeActivity(ctx: TenantContext, kind: Completion["kind"], id: string): Promise<Completion> {
  const current = kind === "TASK" ? await getTask(ctx, id) : await getEvent(ctx, id);
  const status = current.status;
  if (status === "DONE" || status === "CANCELED") throw new ConflictError("A atividade já está encerrada. Recarregue a página.");
  if (kind === "TASK") await changeTaskStatus(ctx, id, "DONE");
  else await changeEventStatus(ctx, id, "DONE");
  return { kind, id, status, stageId: "stageId" in current ? current.stageId : null };
}

/** Desfaz o clique: só se ela continua concluída. */
export async function undoCompletion(ctx: TenantContext, c: Completion) {
  const current = c.kind === "TASK" ? await getTask(ctx, c.id) : await getEvent(ctx, c.id);
  if (current.status !== "DONE") throw new ConflictError("A atividade mudou depois da conclusão. Confira a situação dela.");
  if (c.kind === "EVENT") return changeEventStatus(ctx, c.id, c.status);
  const stage = c.stageId ? await db.taskStage.findFirst({ where: { id: c.stageId, organizationId: ctx.organizationId, active: true, status: c.status }, select: { id: true } }) : null;
  if (stage) return setTaskStage(ctx, c.id, stage.id);
  return changeTaskStatus(ctx, c.id, c.status);
}
