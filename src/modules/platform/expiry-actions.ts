"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { createExpiry, deleteExpiry, renewExpiry } from "@/server/services/platform-expiry.service";

const schema = z.object({ name: z.string().max(200), kind: z.enum(["TOKEN", "DOMINIO", "CERTIFICADO", "OUTRO"]), expiresOn: z.string().max(10), warnDays: z.number() });

export async function createExpiryAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await createExpiry(pc, parse(schema, input));
    revalidatePath("/admin/saude");
    return undefined;
  });
}
export async function renewExpiryAction(id: string, expiresOn: string): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await renewExpiry(pc, parse(uuidSchema, id), parse(z.string().max(10), expiresOn));
    revalidatePath("/admin/saude");
    return undefined;
  });
}
export async function deleteExpiryAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await deleteExpiry(pc, parse(uuidSchema, id));
    revalidatePath("/admin/saude");
    return undefined;
  });
}
