"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { addDomain, removeDomain, verifyDomain } from "@/server/services/office-domain.service";
import type { PlatformCtx } from "@/server/services/platform.service";
import { assertRole } from "@/server/services/platform-wave12.service";

async function act(fn: (pc: PlatformCtx) => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await assertRole(pc, "contas");
    await fn(pc);
    revalidatePath("/admin/escritorios");
    return undefined;
  });
}
const id = (v: unknown) => parse(uuidSchema, v);

export async function addDomainAction(organizationId: string, domain: string) {
  return act((pc) => addDomain(pc, id(organizationId), parse(z.string().max(253), domain)));
}
export async function verifyDomainAction(organizationId: string) {
  return act((pc) => verifyDomain(pc, id(organizationId)));
}
export async function removeDomainAction(organizationId: string) {
  return act((pc) => removeDomain(pc, id(organizationId)));
}
