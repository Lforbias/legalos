"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { can } from "@/server/context";
import { parse, runAction } from "@/server/action-helpers";
import { chargeRequest, createRequest, fileMessage, listRequests, rejectMessage, saveReminderSettings, setItem, setRemindersEnabled, setRequestReminder } from "@/server/services/document-request.service";
import { requireTenant } from "@/server/session";
import { db } from "@/lib/db/client";
import { assertConversationVisible } from "@/server/services/chat-visibility";

function refresh(clientId: string) {
  revalidatePath(`/clientes/${parse(uuidSchema, clientId)}`);
  revalidatePath("/atendimento");
}

export async function createRequestAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const v = parse(z.object({ clientId: uuidSchema, caseId: uuidSchema.nullable().optional(), title: z.string().max(120), items: z.string().max(6000) }), input);
    await createRequest(ctx, { ...v, items: v.items.split("\n") });
    refresh(v.clientId);
    return undefined;
  });
}

export async function requestReminderAction(requestId: string, clientId: string, enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setRequestReminder(ctx, parse(uuidSchema, requestId), parse(z.boolean(), enabled));
    refresh(clientId);
    return undefined;
  });
}

export async function requestItemAction(pendingId: string, clientId: string, action: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setItem(ctx, parse(uuidSchema, pendingId), parse(z.enum(["RECEIVED", "WAIVED", "ILLEGIBLE"]), action));
    refresh(clientId);
    return undefined;
  });
}

export async function fileMessageAction(clientId: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const v = parse(z.object({ pendingId: uuidSchema, messageId: uuidSchema, complete: z.boolean() }), input);
    await fileMessage(ctx, v);
    refresh(clientId);
    return undefined;
  });
}

export async function rejectMessageAction(clientId: string, input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await rejectMessage(ctx, parse(z.object({ pendingId: uuidSchema, messageId: uuidSchema }), input));
    refresh(clientId);
    return undefined;
  });
}

export async function chargeRequestAction(requestId: string, clientId: string, text: string): Promise<ActionState<{ status: string; error: string | null; conversationId: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await chargeRequest(ctx, parse(uuidSchema, requestId), parse(z.string().max(1000), text));
    refresh(clientId);
    return r;
  });
}

/** Caixa dentro da conversa: o que falta deste cliente e os arquivos desta conversa. */
export async function chatRequestsAction(conversationId: string) {
  return runAction(async () => {
    const { ctx, organization } = await requireTenant();
    const id = parse(uuidSchema, conversationId);
    await assertConversationVisible(ctx, id);
    const c = await db.whatsappConversation.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { clientId: true } });
    if (!c?.clientId) return null;
    const d = await listRequests(ctx, c.clientId, organization.name, { conversationId: id });
    return {
      clientId: c.clientId,
      canFile: can(ctx, "documents:write") && can(ctx, "clients:write"),
      canReview: can(ctx, "clients:write"),
      missing: d.requests.flatMap((r) => r.items.filter((i) => i.status !== "DONE").map((i) => ({ pendingId: i.pendingId, label: `${i.title} (${r.title})` }))),
      received: d.received.map((m) => ({ messageId: m.messageId, name: m.name, at: m.at.toISOString() })),
    };
  });
}

export async function reminderSettingsAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveReminderSettings(ctx, parse(z.object({ intervalDays: z.number(), maxReminders: z.number(), sendHour: z.number(), templateId: uuidSchema.nullable() }), input));
    revalidatePath("/atendimento/configuracoes");
    return undefined;
  });
}

export async function reminderSwitchAction(enabled: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setRemindersEnabled(ctx, parse(z.boolean(), enabled));
    revalidatePath("/atendimento/configuracoes");
    return undefined;
  });
}
