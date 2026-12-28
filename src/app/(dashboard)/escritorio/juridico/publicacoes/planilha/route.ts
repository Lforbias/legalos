import { NextResponse, type NextRequest } from "next/server";
import { ForbiddenError } from "@/lib/permissions/check";
import { toCsv } from "@/lib/reports/csv";
import { toXlsx, XLSX_MIME } from "@/lib/reports/xlsx";
import { RateLimiter } from "@/lib/security/rate-limit";
import { errorResponse } from "@/server/http";
import { audit } from "@/server/services/audit.service";
import { exportCentralRows, parseCentralQuery } from "@/server/services/central-judicial.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);

/** Planilha da Central Judicial com os filtros da tela (Excel por padrão; `formato=csv` para CSV). Auditada. */
export async function GET(req: NextRequest) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { ctx } = tenant;
    if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "Muitas exportações. Aguarde um instante." }, { status: 429 });
    const sp = Object.fromEntries(req.nextUrl.searchParams.entries());
    const t = await exportCentralRows(ctx, parseCentralQuery(sp));
    await audit({ action: "central.export", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "court_notice", metadata: { rows: t.rows.length }, meta: ctx.meta });
    const base = `publicacoes-${new Date().toISOString().slice(0, 10)}`;
    const common = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (sp.formato === "csv") return new NextResponse(toCsv(t.headers, t.rows), { status: 200, headers: { ...common, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${base}.csv"` } });
    const buf = await toXlsx("Publicações", t.headers, t.rows);
    return new NextResponse(new Uint8Array(buf), { status: 200, headers: { ...common, "content-type": XLSX_MIME, "content-disposition": `attachment; filename="${base}.xlsx"` } });
  } catch (err) {
    if (err instanceof ForbiddenError) return NextResponse.json({ error: err.message }, { status: 403 });
    return errorResponse(err);
  }
}
