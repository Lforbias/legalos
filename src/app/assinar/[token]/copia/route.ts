import { NextResponse, type NextRequest } from "next/server";
import { publicSignedCopy } from "@/server/services/signature-legalos.service";
import { getRequestMeta } from "@/server/session";

export const dynamic = "force-dynamic";

/** "Baixar minha cópia": o PDF assinado, só para quem assinou e tem o próprio link. Sempre como anexo e nunca em cache. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const copy = await publicSignedCopy(token, await getRequestMeta()).catch(() => null);
  const headers = { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
  if (!copy) return new NextResponse("Cópia indisponível por este link. Peça o documento ao escritório.", { status: 404, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  const ascii = copy.fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  return new NextResponse(new Uint8Array(copy.bytes), {
    status: 200,
    headers: { ...headers, "Content-Type": "application/pdf", "Content-Length": String(copy.bytes.length), "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(copy.fileName)}` },
  });
}
