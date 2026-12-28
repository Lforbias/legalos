import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { RateLimiter } from "@/lib/security/rate-limit";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { sendViaAssinaAi } from "@/server/services/assinaai.service";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(20, 60_000);

/** Envia um PDF (multipart: `file` + campos do pedido) para assinatura no Assina AI e registra o pedido. */
export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { ctx } = tenant;
    if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });
    const declared = Number(req.headers.get("content-length") ?? 0);
    if (declared > 8 * 1024 * 1024 + 64 * 1024) return NextResponse.json({ error: "O PDF precisa ter até 8 MB." }, { status: 413 });
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Selecione o PDF." }, { status: 422 });
    const fields: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v;
    const created = await sendViaAssinaAi(ctx, fields, { name: file.name, buffer: Buffer.from(await file.arrayBuffer()) });
    revalidatePath("/assinaturas");
    revalidatePath("/alertas");
    if (created.caseId) revalidatePath(`/processos/${created.caseId}`);
    return NextResponse.json({ id: created.id }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
