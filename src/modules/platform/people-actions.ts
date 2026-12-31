"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { changeOfficeOwner, endDevices, officeMembers, userDevices } from "@/server/services/platform-people.service";
import { setErrorIssue } from "@/server/services/platform-errors.service";

export async function officeMembersAction(orgId: string): Promise<ActionState<Awaited<ReturnType<typeof officeMembers>>>> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    return officeMembers(pc, parse(uuidSchema, orgId));
  });
}
export async function changeOfficeOwnerAction(orgId: string, userId: string): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await changeOfficeOwner(pc, parse(uuidSchema, orgId), parse(uuidSchema, userId));
    revalidatePath("/admin/escritorios");
    return undefined;
  });
}
export async function userDevicesAction(userId: string): Promise<ActionState<Awaited<ReturnType<typeof userDevices>>>> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    return userDevices(pc, parse(uuidSchema, userId));
  });
}
export async function endDevicesAction(userId: string, sessionId?: string): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await endDevices(pc, parse(uuidSchema, userId), sessionId ? parse(uuidSchema, sessionId) : undefined);
    return undefined;
  });
}
export async function setErrorIssueAction(input: unknown): Promise<ActionState> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    await setErrorIssue(pc, parse(z.object({ source: z.string().max(60), message: z.string().max(2000), status: z.string().max(20), ownerName: z.string().max(60) }), input));
    revalidatePath("/admin/developer");
    return undefined;
  });
}
