import { NextResponse } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { chatExportOriginal } from "@/server/services/chat-export.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Baixa o arquivo original, byte a byte como foi enviado. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const id = uuidSchema.safeParse((await params).id);
    if (!id.success) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
    const file = await chatExportOriginal(tenant.ctx, id.data);
    return new NextResponse(new Uint8Array(file.data), {
      headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
