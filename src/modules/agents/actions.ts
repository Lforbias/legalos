"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema, type ActionState } from "@/lib/validation/common";
import { advanceRun, cancelRun, getRunView } from "@/server/agents/orchestrator/engine";
import { planAndRun } from "@/server/agents/orchestrator/planner";
import type { GatewaySession } from "@/server/agents/registry/types";
import type { TenantContext } from "@/server/context";
import { parse, runAction } from "@/server/action-helpers";
import { requireTenant } from "@/server/session";

/** Sessão do agente interno: sempre a pessoa logada, no escritório ativo. Nunca grava sem aprovação. */
const appSession = (tenant: TenantContext): GatewaySession => ({
  tenant, channel: "AGENT", connection: "LegalOS", provider: "RUTE", principalId: `session:${tenant.userId}`, scopes: new Set(["read", "propose"]),
});

export async function startAgentRunAction(goal: string): Promise<ActionState<{ id: string; state: string }>> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const r = await planAndRun(appSession(ctx), parse(z.string().trim().min(5, "Descreva o pedido.").max(500), goal));
    revalidatePath("/rute");
    return { id: r.id, state: r.state };
  });
}

export async function refreshAgentRunAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    const run = await getRunView(ctx, parse(uuidSchema, id));
    if (run.state === "WAITING_APPROVAL") await advanceRun(appSession(ctx), run.id);
    revalidatePath("/rute");
    return undefined;
  });
}

export async function cancelAgentRunAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    const { ctx } = await requireTenant();
    await cancelRun(ctx, parse(uuidSchema, id));
    revalidatePath("/rute");
    return undefined;
  });
}
