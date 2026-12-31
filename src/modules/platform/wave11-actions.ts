"use server";
import { assertRole } from "@/server/services/platform-wave12.service";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { parse, runAction } from "@/server/action-helpers";
import { requirePlatform } from "@/server/platform";
import { assertRecentConfirm } from "@/server/services/platform-wave10.service";
import { cancelScheduledPrice, runCustomerPath, saveProposalPreview, schedulePrice, setBillingPause, setRing, setRingVersion, setTrust } from "@/server/services/platform-wave11.service";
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

export async function savePreviewAction(proposalId: string, i: { previewUrl: string; beforeNote: string; afterNote: string }) {
  return act("/admin/aprovacoes", (pc) => saveProposalPreview(pc, id(proposalId), parse(z.object({ previewUrl: z.string().max(500), beforeNote: z.string().max(1000), afterNote: z.string().max(1000) }), i)));
}
export async function testPathAction() {
  return act("/admin/saude", () => runCustomerPath());
}
export async function setRingAction(runtimeId: string, ring: string) {
  return act("/admin/box", (pc) => setRing(pc, id(runtimeId), text(ring, 20)));
}
export async function setRingVersionAction(ring: string, version: string) {
  return act("/admin/box", (pc) => setRingVersion(pc, text(ring, 20), text(version, 20)));
}
export async function setTrustAction(on: boolean) {
  return act("/admin/conteudo", (pc) => setTrust(pc, parse(z.boolean(), on)));
}
export async function schedulePriceAction(planKey: string, priceCents: number, applyOn: string) {
  return act("/admin/planos", async (pc) => { await assertRole(pc, "dinheiro"); await assertRecentConfirm(pc); await schedulePrice(pc, text(planKey, 40), parse(z.number(), priceCents), text(applyOn, 10)); });
}
export async function cancelPriceAction(planKey: string) {
  return act("/admin/planos", (pc) => cancelScheduledPrice(pc, text(planKey, 40)));
}
export async function billingPauseAction(organizationId: string, until: string | null, reason: string) {
  return act("/admin/escritorios", async (pc) => { await assertRole(pc, "dinheiro"); await assertRecentConfirm(pc); await setBillingPause(pc, id(organizationId), until === null ? null : text(until, 10), text(reason, 200)); });
}
