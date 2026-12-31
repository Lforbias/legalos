"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { blockEmail, createCannedReply, deleteCannedReply, proposalFromReport, setOfficeTags, snoozeProposal, unblockEmail } from "@/server/services/platform-tools.service";
import type { PlatformCtx } from "@/server/services/platform.service";

const text = (max: number) => z.string().max(max);

async function act(path: string, fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await fn(pc);
    revalidatePath(path);
    return undefined;
  });
}

export async function setOfficeTagsAction(orgId: string, tags: string) {
  return act("/admin/escritorios", (pc) => setOfficeTags(pc, parse(uuidSchema, orgId), parse(text(300), tags)));
}
export async function blockEmailAction(value: string, reason: string) {
  return act("/admin/usuarios", (pc) => blockEmail(pc, parse(text(200), value), parse(text(200), reason)));
}
export async function unblockEmailAction(value: string) {
  return act("/admin/usuarios", (pc) => unblockEmail(pc, parse(text(200), value)));
}
export async function createCannedReplyAction(title: string, body: string) {
  return act("/admin/reportes", (pc) => createCannedReply(pc, parse(text(80), title), parse(text(2000), body)));
}
export async function deleteCannedReplyAction(id: string) {
  return act("/admin/reportes", (pc) => deleteCannedReply(pc, parse(uuidSchema, id)));
}
export async function proposalFromReportAction(id: string) {
  return act("/admin/aprovacoes", (pc) => proposalFromReport(pc, parse(uuidSchema, id)));
}
export async function snoozeProposalAction(id: string, until: string | null) {
  return act("/admin/aprovacoes", (pc) => snoozeProposal(pc, parse(uuidSchema, id), until === null ? null : parse(text(10), until)));
}
