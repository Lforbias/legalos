import { NextResponse } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { chatExportMedia } from "@/server/services/chat-export.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Áudio, foto ou vídeo de dentro da conversa (com `Range`, para o áudio avançar no Safari). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; seq: string }> }) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const p = await params;
    const id = uuidSchema.safeParse(p.id);
    const seq = Number(p.seq);
    if (!id.success || !Number.isInteger(seq) || seq < 1 || seq > 100_000) return NextResponse.json({ error: "Arquivo não encontrado." }, { status: 404 });
    const file = await chatExportMedia(tenant.ctx, id.data, seq);
    const headers: Record<string, string> = {
      "Content-Type": file.mime,
      "Content-Disposition": `${file.inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
    const size = file.data.length;
    if (range && Number(range[1]) < size) {
      const start = Number(range[1]);
      const end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
      if (end >= start) return new NextResponse(new Uint8Array(file.data.subarray(start, end + 1)), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}` } });
    }
    return new NextResponse(new Uint8Array(file.data), { headers });
  } catch (err) {
    return errorResponse(err);
  }
}
