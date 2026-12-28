import { NextResponse, type NextRequest } from "next/server";
import { authenticateApiKey } from "@/server/services/apikey.service";
import { claimBoxJob } from "@/server/services/box-job.service";

export const dynamic = "force-dynamic";

/** The office-bound worker claims one durable job; payload contains no credentials. */
export async function POST(req: NextRequest) {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return NextResponse.json({ error: "Autenticação necessária." }, { status: 401 });
  const principal = await authenticateApiKey(token, { ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(), userAgent: req.headers.get("user-agent"), correlationId: crypto.randomUUID() });
  if (!principal) return NextResponse.json({ error: "Chave de API inválida, expirada ou revogada." }, { status: 401 });
  if (!principal.scopes.has("court:sync")) return NextResponse.json({ error: "A chave não tem o escopo court:sync." }, { status: 403 });
  const job = await claimBoxJob(principal.ctx.organizationId, principal.keyId);
  return NextResponse.json({ job });
}
