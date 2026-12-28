import { describe, expect, it, vi } from "vitest";
import { addMember, makeOrgWithOwner } from "./helpers";
import { db } from "@/lib/db/client";
import type { TenantContext } from "@/server/context";

const session = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock("@/server/session", () => ({ requireTenant: async () => ({ ctx: session.ctx }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("server-only", () => ({}));

import { createTaskAction } from "@/modules/tasks/actions";
import { setTaskClassificationAction } from "@/modules/tasks/extras-actions";
import { activityDetails } from "@/server/services/activity-details.service";
import { createTask } from "@/server/services/task.service";
import { getTaskClassification, saveTaskLabel } from "@/server/services/task-extras.service";
import { EMPTY_TASK } from "@/modules/tasks/schemas";

const input = { ...EMPTY_TASK, title: "Tarefa com extras" };
const act = (ctx: TenantContext) => (session.ctx = ctx);

describe("criação de tarefa com etiqueta, checklist e colaboradores", () => {
  it("cria e depois marca a etiqueta, na mesma sequência do formulário", async () => {
    const a = await makeOrgWithOwner("label-new"), b = await makeOrgWithOwner("label-other");
    await saveTaskLabel(a.ctx, null, { name: "Urgência", color: "red" });
    await saveTaskLabel(b.ctx, null, { name: "Alheia", color: "blue" });
    const own = await db.taskLabel.findFirstOrThrow({ where: { organizationId: a.org.id } });
    const foreign = await db.taskLabel.findFirstOrThrow({ where: { organizationId: b.org.id } });
    act(a.ctx);
    const created = await createTaskAction(input);
    expect(created.ok).toBe(true);
    const id = created.data!.id;
    expect((await setTaskClassificationAction(id, { typeId: "", labelIds: [own.id] })).ok).toBe(true);
    expect((await getTaskClassification(a.ctx, id)).labels.map((l) => l.name)).toEqual(["Urgência"]);
    expect((await setTaskClassificationAction(id, { typeId: "", labelIds: [foreign.id] })).ok).toBe(false);
    expect((await getTaskClassification(a.ctx, id)).labels.map((l) => l.name)).toEqual(["Urgência"]);
  });

  it("grava checklist e colaboradores junto com a tarefa, pela ação do formulário", async () => {
    const a = await makeOrgWithOwner("extras");
    const colleague = await addMember(a.org.id, "LAWYER", "colab");
    act(a.ctx);
    const res = await createTaskAction(input, undefined, false, {
      collaboratorIds: [colleague.user.id, colleague.user.id],
      checklist: { title: "Documentos", items: ["Procuração", "Comprovante"] },
    });
    expect(res.ok).toBe(true);
    const d = await activityDetails(a.ctx, "TASK", res.data!.id);
    expect(d.collaborators.map((c) => c.id)).toEqual([colleague.user.id]);
    expect(d.checklists).toHaveLength(1);
    expect(d.checklists[0]!.title).toBe("Documentos");
    expect(d.checklists[0]!.items.map((i) => [i.body, i.done])).toEqual([["Procuração", false], ["Comprovante", false]]);
  });

  it("recusa sem criar nada: outro escritório, processo sigiloso e falta de tasks:write", async () => {
    const a = await makeOrgWithOwner("deny"), b = await makeOrgWithOwner("deny-other");
    const colleague = await addMember(a.org.id, "LAWYER", "sem-acesso");
    const reader = await addMember(a.org.id, "LAWYER", "leitor");
    const count = () => db.task.count({ where: { organizationId: a.org.id } });

    await expect(createTask(a.ctx, input, { extras: { collaboratorIds: [b.owner.id] } })).rejects.toThrow();
    const kase = await db.case.create({ data: { organizationId: a.org.id, title: "Segredo", confidential: true } });
    await expect(createTask(a.ctx, { ...input, caseId: kase.id }, { extras: { collaboratorIds: [colleague.user.id] } })).rejects.toThrow(/acesso/);
    const readOnly = { ...reader.ctx, permissions: new Set([...reader.ctx.permissions].filter((p) => p !== "tasks:write")) } as TenantContext;
    await expect(createTask(readOnly, input, { extras: { checklist: { title: "Lista", items: ["x"] } } })).rejects.toThrow();
    expect(await count()).toBe(0);
    expect(await db.activityChecklist.count({ where: { organizationId: a.org.id } })).toBe(0);
    expect(await db.activityCollaborator.count({ where: { organizationId: a.org.id } })).toBe(0);
  });
});
