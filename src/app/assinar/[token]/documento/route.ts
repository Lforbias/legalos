import { NextResponse, type NextRequest } from "next/server";
import { publicDocumentBytes } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

export const dynamic = "force-dynamic";

/** PDF do pedido, só para quem tem o link vigente. Nunca em cache. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const bytes = await publicDocumentBytes(token, await getRequestMeta()).catch(() => null);
  const headers = { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
  if (!bytes) return new NextResponse("Link inválido ou expirado.", { status: 404, headers });
  return new NextResponse(new Uint8Array(bytes), { status: 200, headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="documento.pdf"', "Content-Length": String(bytes.length) } });
}
