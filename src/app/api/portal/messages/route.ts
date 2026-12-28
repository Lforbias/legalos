import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, isSameOrigin } from "@/server/http";
import { MAX_DOCUMENT_BYTES } from "@/server/services/document.service";
import { PENDING_UPLOAD_MAX_FILES, sendMyMessageFiles } from "@/server/services/portal-plus.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Mensagem do cliente do portal com foto ou PDF. multipart: `file` (um ou mais) e `body` (opcional). */
export async function POST(req: NextRequest) {
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    if (!isSameOrigin(req)) return fail("Origem não permitida.", 403);
    const tenant = await getTenant();
    if (!tenant) return fail("Sessão inválida ou expirada.", 401);
    const length = Number(req.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0) return fail("Envio inválido.", 411);
    if (length > MAX_DOCUMENT_BYTES + 100_000) return fail("Os arquivos precisam somar até 8 MB.", 413);
    const form = await req.formData();
    const sent = form.getAll("file").filter((v): v is File => v instanceof File && v.size > 0).slice(0, PENDING_UPLOAD_MAX_FILES + 1);
    const files = await Promise.all(sent.map(async (f) => ({ name: f.name, buffer: Buffer.from(await f.arrayBuffer()) })));
    await sendMyMessageFiles(tenant.ctx, String(form.get("body") ?? ""), files);
    return NextResponse.json({ ok: true }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
