"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireComercial } from "@/server/comercial";
import { requirePlatform } from "@/server/platform";
import { addIdea, addNote, applyFollowUp, markOabChecked, removeIdea, removeNote, retireInstall, setRenewalStage } from "@/server/services/platform-wave8.service";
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
const id = (v: unknown) => parse(uuidSchema, v);

export async function addNoteAction(on: string, note: string) {
  return act("/admin", (pc) => addNote(pc, text(on, 10), text(note, 200)));
}
export async function removeNoteAction(noteId: string) {
  return act("/admin", (pc) => removeNote(pc, id(noteId)));
}
export async function markOabAction(userId: string) {
  return act("/admin/usuarios", (pc) => markOabChecked(pc, id(userId)));
}
export async function retireInstallAction(installId: string) {
  return act("/admin/box", (pc) => retireInstall(pc, id(installId)));
}
export async function setRenewalAction(certificateId: string, stage: string) {
  return act("/admin/box", (pc) => setRenewalStage(pc, id(certificateId), text(stage, 20)));
}
export async function addIdeaAction(title: string, on: string) {
  return act("/admin/conteudo", (pc) => addIdea(pc, text(title, 160), text(on, 10)));
}
export async function removeIdeaAction(ideaId: string) {
  return act("/admin/conteudo", (pc) => removeIdea(pc, id(ideaId)));
}
export async function followUpAction(prospectId: string): Promise<ActionState> {
  return runAction(async () => {
    const { cx } = await requireComercial();
    await applyFollowUp(cx, id(prospectId));
    revalidatePath(`/comercial/escritorios/${prospectId}`);
    return undefined;
  });
}
