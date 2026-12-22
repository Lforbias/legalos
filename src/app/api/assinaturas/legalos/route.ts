import { NextResponse, type NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { RateLimiter } from "@/lib/security/rate-limit";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { createLegalosRequest } from "@/server/services/signature-legalos.service";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(20, 60_000);
const MAX = 8 * 1024 * 1024;

/**
 * Cria um pedido de Assinatura LegalOS. multipart: campo `data` (JSON: título, tipo, signatários…) e, opcionalmente, `file` (PDF novo).
 * Sem `file`, `data.documentId` aponta um PDF já guardado em Documentos. Resposta: id e, se algum link não saiu por e-mail/WhatsApp, o link para o escritório repassar.
 */
export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { ctx } = tenant;
    if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "Muitas requisições. Aguarde um instante." }, { status: 429 });
    if (Number(req.headers.get("content-length") ?? 0) > MAX + 256 * 1024) return NextResponse.json({ error: "O PDF precisa ter até 8 MB." }, { status: 413 });
    const form = await req.formData();
    let data: unknown;
    try { data = JSON.parse(String(form.get("data") ?? "{}")); } catch { return NextResponse.json({ error: "Dados inválidos." }, { status: 422 }); }
    const file = form.get("file");
    const upload = file instanceof File && file.size > 0 ? { name: file.name, buffer: Buffer.from(await file.arrayBuffer()) } : undefined;
    const created = await createLegalosRequest(ctx, data, upload);
    revalidatePath("/assinaturas");
    revalidatePath("/alertas");
    if (created.caseId) revalidatePath(`/processos/${created.caseId}`);
    if (created.clientId) revalidatePath(`/clientes/${created.clientId}`);
    return NextResponse.json({ id: created.id, sentTo: created.sentTo, links: created.links, notes: created.notes }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
