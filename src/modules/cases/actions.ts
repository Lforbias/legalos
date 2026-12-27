"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { can } from "@/server/context";
import { requireTenant } from "@/server/session";
import { clientTimeline } from "@/server/services/client-timeline.service";
import { markEmailCase } from "@/server/services/email-links.service";
import { markWhatsappCases } from "@/server/services/history-whatsapp.service";
import {
  addCaseMember,
  addCaseNote,
  addParty,
  archiveCase,
  changeCaseStatus,
  changePreStage,
  createCase,
  promoteToJudicial,
  renameCaseDepartment,
  removeCaseMember,
  removeParty,
  updateCase,
} from "@/server/services/case.service";
import { consolidatedHistory, type HistoryItem } from "@/server/services/case-extras.service";
import { deleteDocument } from "@/server/services/document.service";
import { PRE_STAGES, promoteSchema, CASE_MEMBER_ROLES, CASE_STATUSES, caseSchema, createCaseSchema, noteSchema, partySchema } from "./schemas";

const touch = (id: string) => {
  revalidatePath("/processos");
  revalidatePath(`/processos/${id}`);
};

/** Painel "Linha completa" (do processo ou do cliente): só é montado quando a pessoa abre. */
export async function fullTimelineAction(target: { caseId: string } | { clientId: string }): Promise<ActionState<{ items: HistoryItem[]; timezone: string; pending: number; canMark: boolean }>> {
  return runAction(async () => {
    const { ctx, organization } = await requireTenant();
    const timeline = "caseId" in target
      ? { items: await consolidatedHistory(ctx, parse(uuidSchema, target.caseId), 200, { complete: true }), pending: 0 }
      : await clientTimeline(ctx, parse(uuidSchema, target.clientId));
    return { ...timeline, timezone: organization.timezone, canMark: can(ctx, "whatsapp:write") && can(ctx, "cases:read") };
  });
}

export async function markWhatsappAction(input: { conversationId: string; refKey: string; caseIds: string[] }): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    // o e-mail tem um processo só por assunto
    if (input.refKey === "email") await markEmailCase(ctx, parse(uuidSchema, input.conversationId), parse(uuidSchema.nullable(), input.caseIds[0] ?? null));
    else await markWhatsappCases(ctx, input);
    return undefined;
  });
}

export async function createCaseAction(input: unknown): Promise<ActionState<{ id: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const c = await createCase(ctx, parse(createCaseSchema, input));
    revalidatePath("/processos");
    return { id: c.id };
  });
}

export async function updateCaseAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await updateCase(ctx, parse(uuidSchema, id), parse(caseSchema, input));
    touch(id);
    return undefined;
  });
}

export async function changeCaseStatusAction(id: string, status: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await changeCaseStatus(ctx, parse(uuidSchema, id), parse(z.enum(CASE_STATUSES), status));
    touch(id);
    return undefined;
  });
}

export async function changePreStageAction(id: string, stage: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await changePreStage(ctx, parse(uuidSchema, id), parse(z.enum(PRE_STAGES), stage));
    touch(id);
    return undefined;
  });
}

export async function promoteToJudicialAction(id: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await promoteToJudicial(ctx, parse(uuidSchema, id), parse(promoteSchema, input));
    touch(id);
    return undefined;
  });
}

export async function archiveCaseAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await archiveCase(ctx, parse(uuidSchema, id));
    revalidatePath("/processos");
    return undefined;
  });
}

export async function addPartyAction(caseId: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await addParty(ctx, parse(uuidSchema, caseId), parse(partySchema, input));
    touch(caseId);
    return undefined;
  });
}

export async function removePartyAction(caseId: string, partyId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await removeParty(ctx, parse(uuidSchema, caseId), parse(uuidSchema, partyId));
    touch(caseId);
    return undefined;
  });
}

export async function addMemberAction(caseId: string, userId: string, role: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await addCaseMember(ctx, parse(uuidSchema, caseId), parse(uuidSchema, userId), parse(z.enum(CASE_MEMBER_ROLES), role));
    touch(caseId);
    return undefined;
  });
}

export async function removeMemberAction(caseId: string, userId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await removeCaseMember(ctx, parse(uuidSchema, caseId), parse(uuidSchema, userId));
    touch(caseId);
    return undefined;
  });
}

export async function addNoteAction(caseId: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await addCaseNote(ctx, parse(uuidSchema, caseId), parse(noteSchema, input));
    touch(caseId);
    return undefined;
  });
}

export async function deleteDocumentAction(documentId: string, revalidate: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await deleteDocument(ctx, parse(uuidSchema, documentId));
    // só revalida caminhos internos conhecidos
    if (/^\/(processos|clientes)\/[0-9a-f-]{36}$/.test(revalidate)) revalidatePath(revalidate);
    return undefined;
  });
}

export async function renameDepartmentAction(id: string, name: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await renameCaseDepartment(ctx, parse(uuidSchema, id), parse(z.string().trim().min(2).max(80), name));
    revalidatePath("/processos", "layout");
    return undefined;
  });
}
