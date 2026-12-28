import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { getObjectStream } from "@/lib/storage/local-storage";
import { getDocumentForDownload } from "@/server/services/document.service";
import { errorResponse, fileError } from "@/server/http";
import { ForbiddenError, NotFoundError } from "@/lib/permissions/check";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** Download autenticado; prévia inline para PDF/imagens e HTML em sandbox. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let id = "";
  try {
    const tenant = await getTenant();
    if (!tenant) return fileError(req, 401, "Sessão inválida ou expirada.");
    const parsed = uuidSchema.safeParse((await params).id);
    if (!parsed.success) return fileError(req, 404, "Documento não encontrado.");
    id = parsed.data;
    const vParam = req.nextUrl.searchParams.get("v");
    const version = vParam && /^[0-9]{1,5}$/.test(vParam) ? Number(vParam) : undefined;
    const doc = await getDocumentForDownload(tenant.ctx, parsed.data, version);
    const inline = req.nextUrl.searchParams.get("inline") === "1";
    const baseMime = doc.mimeType.split(";")[0]!.trim().toLowerCase();
    if (inline && !["application/pdf", "image/png", "image/jpeg", "text/html", "text/plain", "text/csv"].includes(baseMime)) return fileError(req, 415, "Este formato só está disponível para download.", [{ href: `/api/documents/${id}`, label: "Baixar" }]);
    const stream = await getObjectStream(doc.storageKey).catch(() => null);
    if (!stream) return fileError(req, 410, "Não foi possível abrir este arquivo: ele não está no armazenamento.", [
      { href: `/api/documents/${id}${req.nextUrl.search}`, label: "Tentar de novo" },
      { href: `/documentos/${id}`, label: "Enviar o arquivo outra vez" },
    ]);
    const asciiName = doc.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new NextResponse(stream, {
      headers: {
        "Content-Type": doc.mimeType,
        "Content-Length": String(doc.sizeBytes),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": inline ? "SAMEORIGIN" : "DENY",
        "Content-Security-Policy": inline && doc.mimeType === "text/html"
          ? "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src data:; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox; frame-ancestors 'self'"
          : "default-src 'none'; frame-ancestors 'self'",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ForbiddenError) return fileError(req, err instanceof NotFoundError ? 404 : 403, err.message);
    return errorResponse(err);
  }
}
