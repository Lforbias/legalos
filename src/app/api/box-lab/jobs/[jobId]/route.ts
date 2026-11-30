import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { authenticateApiKey } from "@/server/services/apikey.service";
import { updateBoxJobFromWorker } from "@/server/services/box-job.service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return NextResponse.json({ error: "Autenticação necessária." }, { status: 401 });
    const principal = await authenticateApiKey(token, { ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(), userAgent: req.headers.get("user-agent"), correlationId: crypto.randomUUID() });
    if (!principal) return NextResponse.json({ error: "Chave de API inválida, expirada ou revogada." }, { status: 401 });
    if (!principal.scopes.has("court:sync")) return NextResponse.json({ error: "A chave não tem o escopo court:sync." }, { status: 403 });
    const id = uuidSchema.parse((await params).jobId);
    const input = await req.json().catch(() => null);
    return NextResponse.json(await updateBoxJobFromWorker(principal.ctx.organizationId, principal.keyId, id, input));
  } catch (error) {
    return errorResponse(error);
  }
}
