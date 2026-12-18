import { NextResponse, type NextRequest } from "next/server";
import { handleAssinaAiWebhook } from "@/server/services/assinaai.service";

export const dynamic = "force-dynamic";
const MAX_BODY = 512 * 1024;

/** Aviso da Assina AI (DOCUMENT_CREATED / SIGNED / COMPLETED). O endereço leva um código por escritório e a entrega é validada por HMAC-SHA256. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f0-9]{48}$/.test(token)) return NextResponse.json({ error: "Não encontrado." }, { status: 404 });
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return NextResponse.json({ error: "Corpo grande demais." }, { status: 413 });
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "Corpo grande demais." }, { status: 413 });
  const r = await handleAssinaAiWebhook(token, raw, req.headers.get("x-webhook-signature"));
  return NextResponse.json({ ok: r.status === 200 }, { status: r.status });
}
