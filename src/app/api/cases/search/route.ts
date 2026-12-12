import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { RateLimiter } from "@/lib/security/rate-limit";
import { searchCaseOptions } from "@/server/services/case.service";
import { errorResponse } from "@/server/http";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(120, 60_000);

/** Autocompletar de processos (seletor em formulários). `cliente` limita aos processos em que ele é parte. */
export async function GET(req: NextRequest) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (!limiter.check(tenant.ctx.userId)) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const sp = req.nextUrl.searchParams;
    const client = sp.get("cliente");
    const clientId = client && z.uuid().safeParse(client).success ? client : null;
    const items = await searchCaseOptions(tenant.ctx, { q: sp.get("q") ?? "", clientId });
    return NextResponse.json({ items });
  } catch (err) {
    return errorResponse(err);
  }
}
