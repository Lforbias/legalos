import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { getTenant } from "@/server/session";
import { readIdentityFile } from "@/server/services/signature-identity.service";

export const dynamic = "force-dynamic";

/** Imagem da conferência de identidade (decifrada na hora). Só para quem tem sessão no escritório dono e pode gravar documentos. Nunca em cache. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ fileId: string }> }) {
  try {
    const { fileId } = await params;
    const id = uuidSchema.safeParse(fileId);
    if (!id.success) return NextResponse.json({ error: "Arquivo não encontrado." }, { status: 404 });
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const f = await readIdentityFile(tenant.ctx, id.data);
    return new NextResponse(new Uint8Array(f.buffer), {
      status: 200,
      headers: {
        "Content-Type": f.mime, "Content-Length": String(f.buffer.length), "Content-Disposition": `inline; filename="${f.name}"`,
        "Cache-Control": "no-store, max-age=0", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
