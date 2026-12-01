import "server-only";
import { db } from "@/lib/db/client";
import { assertCan, type TenantContext } from "@/server/context";

const ONLINE_WINDOW_MS = 2 * 60_000;

/** Read-only office status for the TJSP/eproc Box runtime. Never returns credentials or API key metadata. */
export async function getTjspEprocRuntimeStatus(ctx: TenantContext, now = new Date()) {
  assertCan(ctx, "integrations:manage");
  const runtime = await db.boxLabRuntime.findFirst({
    where: { organizationId: ctx.organizationId, adapters: { has: "tjsp-eproc" } },
    orderBy: { lastHeartbeatAt: "desc" },
    select: {
      label: true,
      status: true,
      sessionState: true,
      automaticTransfer: true,
      adapters: true,
      lastHeartbeatAt: true,
      lastSyncAt: true,
    },
  });
  if (!runtime) return { state: "NOT_CONNECTED" as const, runtime: null };
  const heartbeatFresh = now.getTime() - runtime.lastHeartbeatAt.getTime() <= ONLINE_WINDOW_MS;
  const workerOnline = runtime.status === "online" && heartbeatFresh;
  const ready = workerOnline && runtime.sessionState === "authenticated" && runtime.automaticTransfer && runtime.adapters.includes("tjsp-eproc");
  return {
    state: ready ? "READY" as const : workerOnline ? "NEEDS_ATTENTION" as const : "OFFLINE" as const,
    runtime: { ...runtime, workerOnline, ready },
  };
}
