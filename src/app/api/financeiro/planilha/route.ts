import { NextResponse, type NextRequest } from "next/server";
import { isYmd, todayYmd } from "@/lib/dates/ymd";
import { toXlsx, XLSX_MIME } from "@/lib/reports/xlsx";
import { RateLimiter } from "@/lib/security/rate-limit";
import { errorResponse } from "@/server/http";
import { recordExport } from "@/server/services/export.service";
import { SCREENS, screenTable } from "@/server/services/finance-docs.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);

/** "Exportar Excel" das telas do Financeiro. GET /api/financeiro/planilha?tela=anual&ano=2026 */
export async function GET(req: NextRequest) {
  try {
    const t = await getTenant();
    if (!t) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { ctx } = t;
    if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "Muitas exportações. Aguarde um instante." }, { status: 429 });
    const sp = req.nextUrl.searchParams;
    const screen = SCREENS.find((s) => s === sp.get("tela"));
    if (!screen) return NextResponse.json({ error: "Exportação desconhecida." }, { status: 422 });
    const today = todayYmd(ctx.timezone);
    const de = sp.get("de") ?? "", ate = sp.get("ate") ?? "";
    const from = isYmd(de) ? de : `${today.slice(0, 7)}-01`;
    const to = isYmd(ate) && ate >= from ? ate : today;
    const year = /^\d{4}$/.test(sp.get("ano") ?? "") ? Number(sp.get("ano")) : Number(today.slice(0, 4));
    const account = sp.get("conta") ?? "";
    if (screen === "razao" && !/^[0-9a-f-]{36}$/i.test(account)) return NextResponse.json({ error: "Escolha a conta." }, { status: 422 });
    const table = await screenTable(ctx, screen, { from, to, year, q: sp.get("q") ?? "", account, by: sp.get("por") === "centro" ? "costCenter" : "client" });
    await recordExport(ctx, screen, table.rows.length, "xlsx");
    const buf = await toXlsx(table.label, table.headers, table.rows);
    return new NextResponse(new Uint8Array(buf), { headers: { "content-type": XLSX_MIME, "content-disposition": `attachment; filename="${screen}-${today}.xlsx"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (e) {
    return errorResponse(e);
  }
}
