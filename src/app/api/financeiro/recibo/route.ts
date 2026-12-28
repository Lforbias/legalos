import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { paymentReceiptPdf } from "@/server/services/finance-docs.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Recibo (PDF) de um recebimento. GET /api/financeiro/recibo?lancamento=<id>&baixa=<id> */
export async function GET(req: NextRequest) {
  try {
    const t = await getTenant();
    if (!t) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const sp = req.nextUrl.searchParams;
    const entry = sp.get("lancamento") ?? "", payment = sp.get("baixa") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(entry) || !/^[0-9a-f-]{36}$/i.test(payment)) return NextResponse.json({ error: "Recebimento não encontrado." }, { status: 404 });
    const r = await paymentReceiptPdf(t.ctx, entry, payment);
    return new NextResponse(new Uint8Array(r.bytes), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${r.name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (e) {
    return errorResponse(e);
  }
}
