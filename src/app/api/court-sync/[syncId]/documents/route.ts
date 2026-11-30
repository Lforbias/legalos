import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { COURT_DOCUMENT_MAX_BYTES, ingestCourtDocument } from "@/server/services/court-document-ingest.service";
import { authenticateApiKey } from "@/server/services/apikey.service";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(30, 60_000);
const MAX_REQUEST_BYTES = COURT_DOCUMENT_MAX_BYTES + 64 * 1024;

/** Accepts one binary previously captured by the local connector and recorded in the sync manifest. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ syncId: string }> }) {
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
      if (!principal.scopes.has("court:documents:write")) return NextResponse.json({ error: "A chave não tem o escopo court:documents:write." }, { status: 403 });
      ctx = principal.ctx;
    } else {
      if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
      const tenant = await getTenant();
      if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
      ctx = tenant.ctx;
    }
    if (!limiter.check(principal?.keyId ?? ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });

    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > MAX_REQUEST_BYTES) return NextResponse.json({ error: "O tamanho máximo atual é 8 MB." }, { status: 413 });
    const { syncId: rawSyncId } = await params;
    const syncId = uuidSchema.parse(rawSyncId);
    const form = await req.formData();
    const file = form.get("file");
    const externalDocumentId = form.get("externalDocumentId");
    if (!(file instanceof File) || typeof externalDocumentId !== "string" || !externalDocumentId.trim()) {
      return NextResponse.json({ error: "Envie `file` e `externalDocumentId`." }, { status: 422 });
    }
    if (file.size > COURT_DOCUMENT_MAX_BYTES) return NextResponse.json({ error: "O tamanho máximo atual é 8 MB." }, { status: 413 });
    const result = await ingestCourtDocument(ctx, syncId, externalDocumentId, Buffer.from(await file.arrayBuffer()));
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.name === "ZodError") return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
    return errorResponse(err);
  }
}
