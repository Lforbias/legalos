"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { decideProposal } from "@/server/services/approvals.service";

export async function decideProposalAction(id: string, decision: string, note: string, rollback = "", confirmedRisk = false, publishAt = ""): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await decideProposal(pc, parse(uuidSchema, id), parse(z.enum(["APPROVED", "REJECTED"]), decision), parse(z.string().max(2000), note), parse(z.string().max(2000), rollback), confirmedRisk === true, publishAt ? new Date(parse(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Data inválida."), publishAt) + ":00-03:00") : null);
    revalidatePath("/admin/aprovacoes");
    return undefined;
  });
}
