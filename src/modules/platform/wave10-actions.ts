"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { ValidationError } from "@/lib/permissions/check";
import { RateLimiter } from "@/lib/security/rate-limit";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requireComercial } from "@/server/comercial";
import { requirePlatform } from "@/server/platform";
import { addDemoSlot, bookDemo, confirmIdentity, removeDemoSlot, saveAuditStream, saveChecklistText, saveGiftPolicy, setSunset } from "@/server/services/platform-wave10.service";
import type { PlatformCtx } from "@/server/services/platform.service";

async function act<T = undefined>(path: string, fn: (pc: PlatformCtx) => Promise<T>): Promise<ActionState<T>> {
  return runAction(async () => {
    const { pc } = await requirePlatform();
    const r = await fn(pc);
    revalidatePath(path);
    return r;
  });
}
const text = (v: unknown, max: number) => parse(z.string().max(max), v);

export async function confirmIdentityAction(code: string) {
  return act("/admin", async (pc) => { await confirmIdentity(pc, text(code, 20)); return undefined; });
}
export async function saveChecklistAction(id: string, i: { title: string; detail: string; href: string }) {
  return act("/admin/onboarding", async (pc) => { await saveChecklistText(pc, text(id, 20), parse(z.object({ title: z.string().max(80), detail: z.string().max(200), href: z.string().max(120) }), i)); return undefined; });
}
export async function saveGiftPolicyAction(maxUses: number | null, requireEnd: boolean) {
  return act("/admin/codigos", async (pc) => { await saveGiftPolicy(pc, { maxUses: parse(z.number().nullable(), maxUses), requireEnd: parse(z.boolean(), requireEnd) }); return undefined; });
}
export async function setSunsetAction(prefix: string, date: string | null) {
  return act("/admin/developer", async (pc) => { await setSunset(pc, text(prefix, 120), date === null ? null : text(date, 10)); return undefined; });
}
export async function saveAuditStreamAction(url: string) {
  return act("/admin/auditoria", (pc) => saveAuditStream(pc, text(url, 500)));
}

async function sales(fn: () => Promise<unknown>): Promise<ActionState> {
  return runAction(async () => {
    await requireComercial();
    await fn();
    revalidatePath("/comercial");
    return undefined;
  });
}
export async function addDemoSlotAction(local: string) {
  return sales(() => addDemoSlot(text(local, 16)));
}
export async function removeDemoSlotAction(id: string) {
  return sales(() => removeDemoSlot(parse(uuidSchema, id)));
}

const booking = new RateLimiter(3, 60 * 60_000);
/** Pública: armadilha contra robôs e limite por endereço. */
export async function bookDemoAction(slotId: string, i: { name: string; office: string; phone: string; website: string }): Promise<ActionState> {
  return runAction(async () => {
    const data = parse(z.object({ name: z.string().max(80), office: z.string().max(120), phone: z.string().max(30), website: z.string().max(200) }), i);
    if (data.website) return undefined;
    const h = await headers();
    if (!booking.check(h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown")) throw new ValidationError("Muitos pedidos deste endereço. Tente mais tarde.");
    await bookDemo(parse(uuidSchema, slotId), data);
    return undefined;
  });
}
