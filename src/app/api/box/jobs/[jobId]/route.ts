import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { getBoxJob } from "@/server/services/box-job.service";
import { EPROC_CASE_SYNC_ENGINE, getEprocCaseSyncJob } from "@/server/services/eproc-case-sync.service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { jobId } = await params;
    const parsed = uuidSchema.safeParse(jobId);
    if (!parsed.success) return NextResponse.json({ error: "Identificador de job inválido." }, { status: 422 });
    return NextResponse.json(EPROC_CASE_SYNC_ENGINE() === "vault" ? await getEprocCaseSyncJob(tenant.ctx, parsed.data) : await getBoxJob(tenant.ctx, parsed.data));
  } catch (error) {
    return errorResponse(error);
  }
}
