import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { RateLimiter } from "@/lib/security/rate-limit";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse, isSameOrigin } from "@/server/http";
import { getTenant } from "@/server/session";
import { createTjspEprocBoxJob, getLatestBoxJobForCase } from "@/server/services/box-job.service";
import { EPROC_CASE_SYNC_ENGINE, getLatestEprocCaseSync, requestEprocCaseSync } from "@/server/services/eproc-case-sync.service";

export const dynamic = "force-dynamic";
const limiter = new RateLimiter(10, 60_000);
const schema = z.object({ caseId: uuidSchema, requestKey: z.string().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/) }).strict();

export async function GET(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const caseId = uuidSchema.parse(req.nextUrl.searchParams.get("caseId"));
    // Motor padrão: robô do LegalOS com o acesso do cofre. BOX_CASE_SYNC_ENGINE=boxlab volta ao runtime do Box Lab.
    const job = EPROC_CASE_SYNC_ENGINE() === "vault" ? await getLatestEprocCaseSync(tenant.ctx, caseId) : await getLatestBoxJobForCase(tenant.ctx, caseId);
    return NextResponse.json({ job });
  } catch (error) {
    return errorResponse(error);
  }
}

/** User-facing entry point: tenant and process are resolved from the authenticated LegalOS session. */
export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    if (!limiter.check(tenant.ctx.userId)) return NextResponse.json({ error: "Muitas solicitações. Aguarde um instante." }, { status: 429 });
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Informe o processo e uma chave de solicitação válida." }, { status: 422 });
    const job = EPROC_CASE_SYNC_ENGINE() === "vault"
      ? await requestEprocCaseSync(tenant.ctx, parsed.data.caseId)
      : await createTjspEprocBoxJob(tenant.ctx, parsed.data.caseId, parsed.data.requestKey);
    return NextResponse.json({ id: job.id, status: job.status, message: job.message }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
