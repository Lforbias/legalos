"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { createSample, fillDemoOffice, removeSample, requestDiagnostic, seenTourStep, setNudges, setRole, setTour } from "@/server/services/platform-wave12.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { requireTenant } from "@/server/session";
import { assertCan } from "@/server/context";

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}
const id = (v: unknown) => parse(uuidSchema, v);

export async function setRoleAction(userId: string, role: string) {
  return act("/admin/usuarios", (pc) => setRole(pc, id(userId), parse(z.string().max(20), role)));
}
export async function fillDemoAction(organizationId: string) {
  return act("/admin/escritorios", (pc) => fillDemoOffice(pc, id(organizationId)));
}
export async function setTourAction(on: boolean) {
  return act("/admin/onboarding", (pc) => setTour(pc, parse(z.boolean(), on)));
}
export async function setNudgesAction(on: boolean) {
  return act("/admin/onboarding", (pc) => setNudges(pc, parse(z.boolean(), on)));
}
export async function requestDiagnosticAction(runtimeId: string) {
  return act("/admin/box", (pc) => requestDiagnostic(pc, id(runtimeId)));
}

export async function sampleAction(create: boolean): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    assertCan(ctx, "clients:write");
    assertCan(ctx, "cases:write");
    if (parse(z.boolean(), create)) await createSample(ctx.organizationId);
    else await removeSample(ctx.organizationId);
    revalidatePath("/dashboard");
    return undefined;
  });
}
export async function tourStepAction(step: number): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await seenTourStep(ctx.userId, parse(z.number().int(), step));
    return undefined;
  });
}
