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
      lastHeartbeatAt: new Date(), apiKeyId: principal.keyId, updatedById: principal.ctx.userId,
    },
    update: {
      label: data.label, status: "online", sessionState: data.sessionState,
      adapters: data.adapters, automaticTransfer: data.automaticTransfer,
      lastSyncAt: data.lastSyncAt ? new Date(data.lastSyncAt) : null,
      lastHeartbeatAt: new Date(), apiKeyId: principal.keyId, updatedById: principal.ctx.userId,
    },
    select: { id: true, lastHeartbeatAt: true },
  });
  return NextResponse.json({ ok: true, runtimeId: runtime.id, receivedAt: runtime.lastHeartbeatAt }, { status: 200 });
}
