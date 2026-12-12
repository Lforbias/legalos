"use server";

import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { courtJurimetry, type JurimetryResult } from "@/server/services/jurimetry.service";

export async function courtJurimetryAction(caseId: string, theme: string, refresh = false): Promise<ActionState<JurimetryResult>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    return courtJurimetry(ctx, parse(uuidSchema, caseId), parse(z.string().max(120), theme), { refresh: Boolean(refresh) });
  });
}
