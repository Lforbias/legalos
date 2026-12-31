"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { backToQueue, deleteView, requestChange, reviewProposal, saveView, setScore, tagFiltered } from "@/server/services/platform-wave5.service";
import type { PlatformCtx } from "@/server/services/platform.service";

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}

const text = (v: unknown, max: number) => parse(z.string().max(max), v);
const filterSchema = z.object({ q: z.string().max(80).optional(), status: z.enum(["active", "suspended", "test"]).optional(), tag: z.string().max(24).optional(), team: z.string().max(12).optional() });

export async function saveViewAction(name: string, query: string) {
  return act("/admin/escritorios", (pc) => saveView(pc, text(name, 80), text(query, 400)));
}
export async function deleteViewAction(name: string) {
  return act("/admin/escritorios", (pc) => deleteView(pc, text(name, 40)));
}
export async function tagFilteredAction(filter: unknown, tag: string) {
  return act("/admin/escritorios", (pc) => tagFiltered(pc, parse(filterSchema, filter), text(tag, 40)));
}
export async function requestChangeAction(id: string, note: string) {
  return act("/admin/aprovacoes", (pc) => requestChange(pc, parse(uuidSchema, id), text(note, 2000)));
}
export async function backToQueueAction(id: string) {
  return act("/admin/aprovacoes", (pc) => backToQueue(pc, parse(uuidSchema, id)));
}
export async function setScoreAction(id: string, impact: number, effort: number) {
  return act("/admin/aprovacoes", (pc) => setScore(pc, parse(uuidSchema, id), parse(z.number(), impact), parse(z.number(), effort)));
}
export async function reviewProposalAction(id: string, note: string) {
  return act("/admin/aprovacoes", (pc) => reviewProposal(pc, parse(uuidSchema, id), text(note, 2000)));
}
