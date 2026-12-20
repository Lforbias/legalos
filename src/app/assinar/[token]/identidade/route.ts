import { NextResponse, type NextRequest } from "next/server";
import { IDENTITY_KINDS, MAX_IDENTITY_BODY_BYTES } from "@/lib/signatures/identity";
import { parseFaceReport } from "@/lib/signatures/face";
import { logger } from "@/lib/logging/logger";
import { ValidationError } from "@/lib/permissions/check";
import { isSameOrigin } from "@/server/http";
import { submitIdentity } from "@/server/services/signature-identity.service";
import { getRequestMeta } from "@/server/session";

export const dynamic = "force-dynamic";
export const maxDuration = 120; // o OCR de documento fotografado leva alguns segundos

const headers = { "Cache-Control": "no-store, max-age=0", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

/**
 * Envio de documento com foto (frente e, se houver, verso) e selfie pelo signatário. multipart: `front`, `back` (opcional), `selfie`, `accepted` ("true") e `face` (JSON opcional da selfie guiada).
 * Público (o link é a credencial): confere origem, tamanho total e, no serviço, tipo real da imagem, limites de envio e estado do link.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    if (!isSameOrigin(req)) return fail("Origem não permitida.", 403);
    const length = Number(req.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0) return fail("Envio inválido.", 411);
    if (length > MAX_IDENTITY_BODY_BYTES) return fail("As imagens são grandes demais. Tire as fotos de novo ou reduza o tamanho.", 413);
    const { token } = await params;
    const form = await req.formData();
    const files: { kind: string; buffer: Buffer }[] = [];
    for (const kind of IDENTITY_KINDS) {
      const v = form.get(kind.toLowerCase());
      if (v instanceof File && v.size > 0) files.push({ kind, buffer: Buffer.from(await v.arrayBuffer()) });
    }
    const out = await submitIdentity(token, { accepted: form.get("accepted") === "true", files, face: parseFaceReport(form.get("face")) }, await getRequestMeta());
    return NextResponse.json(out, { status: 201, headers });
  } catch (e) {
    if (e instanceof ValidationError) return fail(e.message, 422);
    logger.error("signature.identity.upload_failed", { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
    return fail("Não foi possível receber as imagens agora. Tente de novo.", 500);
  }
}
