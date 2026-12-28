import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/layout/access-denied";
import { PageHeader } from "@/components/layout/page-header";
import { dateToYmd } from "@/lib/dates/ymd";
import { NotFoundError } from "@/lib/permissions/check";
import { uuidSchema } from "@/lib/validation/common";
import { TaskForm } from "@/modules/tasks/task-form";
import { can } from "@/server/context";
import { getCase, listCaseOptions } from "@/server/services/case.service";
import { listActiveMembers } from "@/server/services/members";
import { getTaskClassification, listTaskLabels } from "@/server/services/task-extras.service";
import { getTask } from "@/server/services/task.service";
import { requireTenant } from "@/server/session";

export const metadata: Metadata = { title: "Editar tarefa" };

export default async function EditTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { ctx } = await requireTenant();
  if (!can(ctx, "tasks:write")) return <AccessDenied />;
  const parsed = uuidSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const t = await getTask(ctx, parsed.data).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
  if (!t) notFound();
  const [members, cases, labels, cls] = await Promise.all([listActiveMembers(ctx), can(ctx, "cases:read") ? listCaseOptions(ctx) : Promise.resolve([]), listTaskLabels(ctx), getTaskClassification(ctx, t.id)]);
  // tarefa ligada a um processo, sem cliente próprio: mostra o cliente do processo já preenchido
  const caseClient = !t.clientId && t.caseId && can(ctx, "cases:read") && can(ctx, "clients:read")
    ? await getCase(ctx, t.caseId).then((c) => c.parties.find((p) => p.isOurClient && p.client && !p.client.deletedAt)?.client ?? null).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)))
    : null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Editar tarefa" />
      <TaskForm
        taskId={t.id}
        labels={labels.map((l) => ({ id: l.id, name: l.name, color: l.color }))}
        initialLabelIds={cls.labels.map((l) => l.id)}
        typeId={cls.type?.id ?? ""}
        members={members}
        cases={cases}
        initialClientLabel={t.client?.name ?? caseClient?.name ?? ""}
        initial={{
          title: t.title, description: t.description ?? "", status: t.status, priority: t.priority,
          dueDate: t.dueDate ? dateToYmd(t.dueDate) : "", assigneeId: t.assigneeId ?? "", caseId: t.caseId ?? "", clientId: t.clientId ?? caseClient?.id ?? "",
        }}
      />
    </div>
  );
}
