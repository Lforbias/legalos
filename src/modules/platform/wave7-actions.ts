"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireComercial } from "@/server/comercial";
import { requirePlatform } from "@/server/platform";
import { requireSession } from "@/server/session";
import { ackAlert, addKnownIssue, listKnownIssues, mergeProspects, removeKnownIssue } from "@/server/services/platform-wave7.service";
import type { PlatformCtx } from "@/server/services/platform.service";

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}

export async function addKnownIssueAction(title: string, note: string) {
  return act("/admin/reportes", (pc) => addKnownIssue(pc, parse(z.string().max(140), title), parse(z.string().max(500), note)));
}
export async function removeKnownIssueAction(id: string) {
  return act("/admin/reportes", (pc) => removeKnownIssue(pc, parse(uuidSchema, id)));
}
export async function ackAlertAction(key: string) {
  return act("/admin/saude", (pc) => ackAlert(pc, parse(z.string().min(1).max(200), key)));
}
export async function mergeProspectsAction(keepId: string, dropId: string): Promise<ActionState> {
  return runAction(async () => {
    const { cx } = await requireComercial();
    await mergeProspects(cx, parse(uuidSchema, keepId), parse(uuidSchema, dropId));
    revalidatePath("/comercial");
    return undefined;
  });
}
export async function knownIssuesAction(): Promise<ActionState<{ id: string; title: string; note: string }[]>> {
  return runAction(async () => {
    await requireSession();
    return listKnownIssues();
  });
}
