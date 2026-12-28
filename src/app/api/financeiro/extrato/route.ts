import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { clientStatementPdf } from "@/server/services/finance-docs.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Extrato (PDF) do dinheiro de um cliente. GET /api/financeiro/extrato?cliente=<id>&de=&ate= */
export async function GET(req: NextRequest) {
  try {
    const t = await getTenant();
    if (!t) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const sp = req.nextUrl.searchParams;
    const client = sp.get("cliente") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(client)) return NextResponse.json({ error: "Cliente não encontrado." }, { status: 404 });
    const r = await clientStatementPdf(t.ctx, client, { from: sp.get("de"), to: sp.get("ate") });
    return new NextResponse(new Uint8Array(r.bytes), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${r.name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (e) {
    return errorResponse(e);
  }
}
