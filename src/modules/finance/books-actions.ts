"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { approveConfident, approveReview, dismissReview, rejectReview, runBpoRoutine, setEntryNfse, type RoutineSummary } from "@/server/services/bpo.service";
import { closePeriod, createLedgerAccount, reopenPeriod, setCategoryLedgerAccount, setLedgerAccountActive, thirdPartyReceive, thirdPartyRetainFee, thirdPartyReverse, thirdPartyTransfer } from "@/server/services/ledger.service";
import { cadenceSchema, ledgerAccountSchema, monthSchema, reopenSchema, retainFeeSchema, reviewDecisionSchema, thirdPartySchema } from "./books-schemas";

const touch = () => {
  for (const p of ["/financeiro", "/financeiro/assistente", "/financeiro/contabil", "/financeiro/fechamento", "/financeiro/terceiros", "/financeiro/lancamentos"]) revalidatePath(p);
};

export async function runRoutineAction(cadence: unknown): Promise<ActionState<RoutineSummary>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await runBpoRoutine(ctx, parse(cadenceSchema, cadence));
    touch();
    return r;
  });
}

export async function approveReviewAction(id: string, decision: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const d = parse(reviewDecisionSchema, decision ?? {});
    await approveReview(ctx, parse(uuidSchema, id), { categoryId: d.categoryId || undefined, costCenterId: d.costCenterId || undefined, clientId: d.clientId || undefined, nfseNumber: d.nfseNumber, note: d.note });
    touch();
    return undefined;
  });
}

export async function rejectReviewAction(id: string, note?: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await rejectReview(ctx, parse(uuidSchema, id), note);
    touch();
    return undefined;
  });
}

export async function dismissReviewAction(id: string, note?: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await dismissReview(ctx, parse(uuidSchema, id), note);
    touch();
    return undefined;
  });
}

export async function approveConfidentAction(): Promise<ActionState<{ approved: number; failed: number }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await approveConfident(ctx);
    touch();
    return r;
  });
}

export async function setEntryNfseAction(entryId: string, number: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setEntryNfse(ctx, parse(uuidSchema, entryId), number);
    touch();
    return undefined;
  });
}

export async function createLedgerAccountAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await createLedgerAccount(ctx, parse(ledgerAccountSchema, input));
    touch();
    return undefined;
  });
}

export async function setLedgerAccountActiveAction(id: string, active: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setLedgerAccountActive(ctx, parse(uuidSchema, id), parse(z.boolean(), active));
    touch();
    return undefined;
  });
}

export async function setCategoryLedgerAccountAction(categoryId: string, ledgerAccountId: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await setCategoryLedgerAccount(ctx, parse(uuidSchema, categoryId), ledgerAccountId ? parse(uuidSchema, ledgerAccountId) : null);
    touch();
    return undefined;
  });
}

export async function closePeriodAction(month: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await closePeriod(ctx, parse(monthSchema, month));
    touch();
    return undefined;
  });
}

export async function reopenPeriodAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const v = parse(reopenSchema, input);
    await reopenPeriod(ctx, v.month, v.reason);
    touch();
    return undefined;
  });
}

export async function thirdPartyReceiveAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await thirdPartyReceive(ctx, parse(thirdPartySchema, input));
    touch();
    return undefined;
  });
}

export async function thirdPartyTransferAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await thirdPartyTransfer(ctx, parse(thirdPartySchema, input));
    touch();
    return undefined;
  });
}

export async function thirdPartyRetainFeeAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await thirdPartyRetainFee(ctx, parse(retainFeeSchema, input));
    touch();
    return undefined;
  });
}

export async function thirdPartyReverseAction(journalId: string, reason: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await thirdPartyReverse(ctx, parse(uuidSchema, journalId), parse(z.string().max(300), reason));
    touch();
    return undefined;
  });
}
