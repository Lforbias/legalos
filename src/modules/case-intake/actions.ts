"use server";

import { revalidatePath } from "next/cache";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { runAction } from "@/server/action-helpers";
import { acceptIntake, answerIntake, cancelIntake, returnIntake, sendIntake, type SendIntakeInput } from "@/server/services/case-intake.service";
import { requireTenant } from "@/server/session";

type Ctx = Awaited<ReturnType<typeof requireTenant>>["ctx"];

async function run(fn: (ctx: Ctx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await fn(ctx);
    revalidatePath("/processos", "layout");
    return undefined;
  });
}

export async function sendIntakeAction(caseId: string, input: SendIntakeInput) {
  return run((ctx) => sendIntake(ctx, uuidSchema.parse(caseId), input));
}
export async function acceptIntakeAction(id: string) {
  return run((ctx) => acceptIntake(ctx, uuidSchema.parse(id)));
}
export async function returnIntakeAction(id: string, kind: "missing" | "refuse", reason: string) {
  return run((ctx) => returnIntake(ctx, uuidSchema.parse(id), kind === "refuse" ? "refuse" : "missing", reason));
}
export async function answerIntakeAction(id: string, answer: string) {
  return run((ctx) => answerIntake(ctx, uuidSchema.parse(id), answer));
}
export async function cancelIntakeAction(id: string) {
  return run((ctx) => cancelIntake(ctx, uuidSchema.parse(id)));
}
