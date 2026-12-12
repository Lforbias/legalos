import { NextResponse, type NextRequest } from "next/server";
import { parseRange } from "@/lib/http/range";
import { getObjectStream } from "@/lib/storage/local-storage";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { getTenant } from "@/server/session";
import { getMessageMedia } from "@/server/services/whatsapp.service";

export const dynamic = "force-dynamic";

/** Só estes tipos abrem no navegador; todo o resto é baixado como anexo (o conteúdo vem de terceiros). */
const INLINE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "video/mp4"]);

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const parsed = uuidSchema.safeParse((await params).id);
    if (!parsed.success) return NextResponse.json({ error: "Arquivo não encontrado." }, { status: 404 });
    const f = await getMessageMedia(tenant.ctx, parsed.data);
    const mime = f.mime.split(";")[0]!.trim().toLowerCase();
    const inline = INLINE.has(mime);
    const range = inline && f.size ? parseRange(req.headers.get("range"), f.size) : null;
    if (range === "invalid") return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${f.size}` } });
    const stream = await getObjectStream(f.key, range ?? undefined).catch(() => null);
    if (!stream) return NextResponse.json({ error: "Arquivo indisponível no armazenamento." }, { status: 410 });
    const ascii = f.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new NextResponse(stream, {
      status: range ? 206 : 200,
      headers: {
        "Content-Type": inline ? mime : "application/octet-stream",
        ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${f.size}`, "Content-Length": String(range.end - range.start + 1) } : f.size ? { "Content-Length": String(f.size) } : {}),
        ...(inline && f.size ? { "Accept-Ranges": "bytes" } : {}),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
