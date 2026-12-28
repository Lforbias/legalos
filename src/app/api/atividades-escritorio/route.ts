import { NextResponse, type NextRequest } from "next/server";
import { RateLimiter } from "@/lib/security/rate-limit";
import { listOfficeActivities } from "@/server/services/office-activity.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(60, 60_000);

/** Painel "Atividades do escritório": autenticado, restrito ao escritório ativo, às permissões e ao sigilo de processos. */
export async function GET(req: NextRequest) {
  const tenant = await getTenant();
  if (!tenant) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { ctx } = tenant;
  if (!limiter.check(ctx.userId)) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const raw = req.nextUrl.searchParams.get("before");
  const before = raw ? new Date(raw) : null;
  if (before && Number.isNaN(before.getTime())) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
  const data = await listOfficeActivities(ctx, { before });
  return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
}
