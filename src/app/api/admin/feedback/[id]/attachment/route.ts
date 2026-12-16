import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { getObjectStream } from "@/lib/storage/local-storage";
import { errorResponse } from "@/server/http";
import { getRequestMeta, getSession } from "@/server/session";
import { getFeedbackAttachmentForDownload } from "@/server/services/feedback.service";
import { resolvePlatformContext } from "@/server/services/platform.service";

export const dynamic = "force-dynamic";

/** Anexo de um reporte de problema/sugestão: só a equipe da plataforma (super-admin com 2FA). Quem não é recebe 404. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession();
    const pc = session ? await resolvePlatformContext(session.user.id, await getRequestMeta()) : null;
    const parsed = uuidSchema.safeParse((await params).id);
    if (!pc || !parsed.success) return NextResponse.json({ error: "Não encontrado." }, { status: 404 });
    const a = await getFeedbackAttachmentForDownload(pc, parsed.data);
    const stream = await getObjectStream(a.storageKey).catch(() => null);
    if (!stream) return NextResponse.json({ error: "Arquivo indisponível no armazenamento." }, { status: 410 });
    const asciiName = a.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    // imagens e PDF podem abrir no navegador (?inline=1); o padrão é baixar
    const inline = req.nextUrl.searchParams.get("inline") === "1" && /^image\/(png|jpeg|webp)$/.test(a.mimeType);
    return new NextResponse(stream, {
      headers: {
        "Content-Type": a.mimeType,
        "Content-Length": String(a.sizeBytes),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(a.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
