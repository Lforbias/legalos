"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { RateLimiter } from "@/lib/security/rate-limit";
import { ValidationError } from "@/lib/permissions/check";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { savePriceAnswer, setApiLimit, setHiddenSections, setMinimumAgentVersion, setRoutineGoal } from "@/server/services/platform-wave9.service";
import type { PlatformCtx } from "@/server/services/platform.service";

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}

export async function setApiLimitAction(organizationId: string, perMinute: number) {
  return act("/admin/developer", (pc) => setApiLimit(pc, parse(uuidSchema, organizationId), parse(z.number(), perMinute)));
}
export async function setRoutineGoalAction(job: string, goal: number) {
  return act("/admin/saude", (pc) => setRoutineGoal(pc, parse(z.string().max(40), job), parse(z.number(), goal)));
}
export async function setHiddenSectionsAction(hidden: string[]) {
  return act("/admin", (pc) => setHiddenSections(pc, parse(z.array(z.string().max(20)).max(10), hidden)));
}
export async function setMinimumAgentVersionAction(version: string) {
  return act("/admin/box", (pc) => setMinimumAgentVersion(pc, parse(z.string().max(20), version)));
}

const survey = new RateLimiter(5, 60 * 60_000);
const answer = z.object({ tooCheap: z.number(), cheap: z.number(), expensive: z.number(), tooExpensive: z.number(), teamSize: z.string().max(20), website: z.string().max(200) });

/** Pública: armadilha contra robôs e limite por endereço. */
export async function priceAnswerAction(input: z.input<typeof answer>): Promise<ActionState> {
  return runAction(async () => {
    const { website, ...i } = parse(answer, input);
    if (website) return undefined;
    const h = await headers();
    if (!survey.check(h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown")) throw new ValidationError("Muitas respostas deste endereço. Tente mais tarde.");
    await savePriceAnswer(i);
    return undefined;
  });
}
