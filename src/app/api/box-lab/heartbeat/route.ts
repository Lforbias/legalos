import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { RateLimiter } from "@/lib/security/rate-limit";
import { db } from "@/lib/db/client";
import { authenticateApiKey } from "@/server/services/apikey.service";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);
const schema = z.object({
  installationId: z.string().uuid(),
  label: z.string().trim().min(1).max(80),
  adapters: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)).max(20),
  sessionState: z.enum(["authenticated", "reauth_required", "closed", "disabled", "unknown"]),
  automaticTransfer: z.boolean(),
  checks: z.array(z.object({ id: z.enum(["disco", "node", "relogio", "memoria"]), ok: z.boolean() })).max(10).optional(),
  diagnostic: z.object({ node: z.string().max(20), platform: z.string().max(40), uptimeHours: z.number(), freeMemoryMb: z.number(), freeDiskGb: z.number().nullable(), lastError: z.string().max(200).nullable() }).strict().optional(),
  version: z.string().regex(/^\d{1,4}(\.\d{1,4}){0,3}$/).optional(),
  lastSyncAt: z.string().datetime({ offset: true }).nullable(),
}).strict();

/** Authenticated machine heartbeat. Stores only runtime/session health metadata, never credentials or case data. */
export async function POST(req: NextRequest) {
  const header = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  if (!token) return NextResponse.json({ error: "Autenticação necessária." }, { status: 401 });
  const principal = await authenticateApiKey(token, {
    ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
    userAgent: req.headers.get("user-agent"), correlationId: crypto.randomUUID(),
  });
  if (!principal) return NextResponse.json({ error: "Chave de API inválida, expirada ou revogada." }, { status: 401 });
  if (!principal.scopes.has("court:sync")) return NextResponse.json({ error: "A chave não tem o escopo court:sync." }, { status: 403 });
  if (!limiter.check(principal.keyId)) return NextResponse.json({ error: "Muitas atualizações. Aguarde um instante." }, { status: 429 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dados de heartbeat inválidos." }, { status: 422 });
  const data = parsed.data;
  const runtime = await db.boxLabRuntime.upsert({
    where: { organizationId_installationId: { organizationId: principal.ctx.organizationId, installationId: data.installationId } },
    create: {
      organizationId: principal.ctx.organizationId, installationId: data.installationId,
      label: data.label, status: "online", sessionState: data.sessionState,
      adapters: data.adapters, automaticTransfer: data.automaticTransfer,
      lastSyncAt: data.lastSyncAt ? new Date(data.lastSyncAt) : null,
      lastHeartbeatAt: new Date(), apiKeyId: principal.keyId, updatedById: principal.ctx.userId, agentVersion: data.version ?? null, checks: data.checks ?? [],
    },
    update: {
      label: data.label, status: "online", sessionState: data.sessionState,
      adapters: data.adapters, automaticTransfer: data.automaticTransfer,
      lastSyncAt: data.lastSyncAt ? new Date(data.lastSyncAt) : null,
      lastHeartbeatAt: new Date(), apiKeyId: principal.keyId, updatedById: principal.ctx.userId, agentVersion: data.version ?? null, checks: data.checks ?? [],
    },
    select: { id: true, lastHeartbeatAt: true, diagnoseRequested: true },
  });
  if (data.diagnostic && runtime.diagnoseRequested) {
    // e-mails e números longos são mascarados de novo aqui, sem confiar no computador
    const lastError = data.diagnostic.lastError?.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[e-mail]").replace(/\d[\d.\-/]{8,}\d/g, "[número]") ?? null;
    await db.boxLabRuntime.update({ where: { id: runtime.id }, data: { diagnoseRequested: false, diagnostic: { ...data.diagnostic, lastError, at: new Date().toISOString() } } });
  }
  return NextResponse.json({ ok: true, runtimeId: runtime.id, receivedAt: runtime.lastHeartbeatAt, collect: runtime.diagnoseRequested && !data.diagnostic }, { status: 200 });
}
