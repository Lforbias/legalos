"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";
import { saveWhatsappNoticePrefs, sendWhatsappNoticeTest } from "@/server/services/notice-whatsapp.service";

export async function saveWhatsappNoticePrefsAction(input: { phone: string; enabled: boolean }): Promise<ActionState<void>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await saveWhatsappNoticePrefs(ctx, parse(z.object({ phone: z.string().max(30), enabled: z.boolean() }), input));
    revalidatePath("/conta");
  });
}

export async function sendWhatsappNoticeTestAction(): Promise<ActionState<void>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await sendWhatsappNoticeTest(ctx);
  });
}

export async function setWhatsappAgentAction(input: { scope: "office" | "me"; on: boolean }): Promise<ActionState<void>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const v = parse(z.object({ scope: z.enum(["office", "me"]), on: z.boolean() }), input);
    const svc = await import("@/server/services/whatsapp-agent.service");
    if (v.scope === "office") await svc.setWhatsappAgentForOffice(ctx, v.on);
    else await svc.setWhatsappAgentForMe(ctx, v.on);
    revalidatePath("/conta");
  });
}
