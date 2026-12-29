"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { actOnFinanceRequest, attachRequestDocument, createFinanceRequest, launchFinanceRequest, linkRequestEntry } from "@/server/services/finance-request.service";
import { requireTenant } from "@/server/session";

const id = z.union([z.literal(""), uuidSchema]);
const short = z.string().max(40);
const request = z.object({ clientId: id, caseId: id, feeContractId: id, title: z.string().max(300), conditions: z.string().max(5000), urgent: z.boolean(), dueOn: short, amount: short, downPayment: short, installments: short, firstDue: short, commissionUserId: id, commissionPercent: short });
const launch = z.object({ total: short, downPayment: short, downDue: short, installments: short, firstDue: short, accountId: id });

const touch = (requestId?: string) => {
  revalidatePath("/financeiro");
  revalidatePath("/financeiro/solicitacoes");
  if (requestId) revalidatePath(`/financeiro/solicitacoes/${requestId}`);
};

export async function createFinanceRequestAction(input: unknown): Promise<ActionState<{ id: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await createFinanceRequest(ctx, parse(request, input));
    touch();
    return { id: r.id };
  });
}

export async function launchFinanceRequestAction(requestId: string, input: unknown): Promise<ActionState<{ count: number; commissionPending: boolean }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await launchFinanceRequest(ctx, parse(uuidSchema, requestId), parse(launch, input));
    touch(requestId);
    return r;
  });
}

export async function linkRequestEntryAction(requestId: string, entryId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await linkRequestEntry(ctx, parse(uuidSchema, requestId), parse(uuidSchema, entryId));
    touch(requestId);
    return undefined;
  });
}

export async function attachRequestDocumentAction(requestId: string, documentId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await attachRequestDocument(ctx, parse(uuidSchema, requestId), parse(id, documentId));
    touch(requestId);
    return undefined;
  });
}

export async function actOnFinanceRequestAction(requestId: string, action: string, text: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await actOnFinanceRequest(ctx, parse(uuidSchema, requestId), parse(z.enum(["comment", "return", "reply", "done", "cancel"]), action), parse(z.string().max(1000), text));
    touch(requestId);
    return undefined;
  });
}
