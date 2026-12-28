import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { acertoPdf } from "@/server/services/acerto.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** PDF do acerto ou do recibo. GET /api/financeiro/acerto?id=<id>&tipo=acerto|recibo */
export async function GET(req: NextRequest) {
  try {
    const t = await getTenant();
    if (!t) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const sp = req.nextUrl.searchParams;
    const id = sp.get("id") ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: "Acerto não encontrado." }, { status: 404 });
    const r = await acertoPdf(t.ctx, id, sp.get("tipo") === "recibo" ? "recibo" : "acerto");
    return new NextResponse(new Uint8Array(r.bytes), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${r.name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (e) {
    return errorResponse(e);
  }
}
