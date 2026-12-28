import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse, isSameOrigin } from "@/server/http";
import { importChatExport, MAX_EXPORT_BYTES } from "@/server/services/chat-export.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);
const TOO_BIG = "O arquivo passa de 16 MB. Exporte um período menor ou \"sem mídia\".";

/** Envio da conversa exportada (multipart): `file`, `clientId` e, se quiser, `caseId`. */
export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    if (!limiter.check(tenant.ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });
    if (Number(req.headers.get("content-length") ?? 0) > MAX_EXPORT_BYTES + 64 * 1024) return NextResponse.json({ error: TOO_BIG }, { status: 413 });
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Selecione o arquivo." }, { status: 422 });
    if (file.size > MAX_EXPORT_BYTES) return NextResponse.json({ error: TOO_BIG }, { status: 413 });
    const caseId = form.get("caseId");
    const row = await importChatExport(tenant.ctx, {
      clientId: uuidSchema.parse(form.get("clientId")),
      caseId: typeof caseId === "string" && caseId ? uuidSchema.parse(caseId) : null,
      fileName: file.name,
      buffer: Buffer.from(await file.arrayBuffer()),
    });
    return NextResponse.json({ id: row.id }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.name === "ZodError") return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
    return errorResponse(err);
  }
}
