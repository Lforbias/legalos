import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { ingestCourtSync } from "@/server/services/court-sync-ingest.service";
import { authenticateApiKey } from "@/server/services/apikey.service";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const limiter = new RateLimiter(20, 60_000);

/** Ingests a normalized read-only receipt from a Box connector; disabled unless explicitly enabled. */
export async function POST(req: NextRequest) {
  try {
    if (process.env.COURT_SYNC_INGEST_ENABLED !== "1") {
      return NextResponse.json({ error: "A entrada de sincronizações judiciais está desativada." }, { status: 404 });
    }
    const correlationId = crypto.randomUUID();
    const header = req.headers.get("authorization") ?? "";
    const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    const principal = token ? await authenticateApiKey(token, { ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(), userAgent: req.headers.get("user-agent"), correlationId }) : null;
    let ctx;
    if (token) {
      if (!principal) return NextResponse.json({ error: "Chave de API inválida, expirada ou revogada." }, { status: 401 });
      if (!principal.scopes.has("court:sync")) return NextResponse.json({ error: "A chave não tem o escopo court:sync." }, { status: 403 });
      ctx = principal.ctx;
    } else {
      if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
      const tenant = await getTenant();
      if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
      ctx = tenant.ctx;
    }
    if (!limiter.check(principal?.keyId ?? ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });

    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_BODY_BYTES) return NextResponse.json({ error: "O resultado excede o limite de 2 MB." }, { status: 413 });
    const text = await req.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return NextResponse.json({ error: "O resultado excede o limite de 2 MB." }, { status: 413 });
    let body: unknown;
    try { body = JSON.parse(text); } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 422 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Corpo inválido." }, { status: 422 });
    const record = body as Record<string, unknown>;
    const caseId = typeof record.caseId === "string" ? uuidSchema.parse(record.caseId) : null;
    const receipt = await ingestCourtSync(ctx, caseId, record.result);
    return NextResponse.json(receipt, { status: 200 });
  } catch (err) {
    if (err instanceof Error && err.name === "ZodError") return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
    return errorResponse(err);
  }
}
