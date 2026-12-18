import { NextResponse, type NextRequest } from "next/server";
import { uuidSchema } from "@/lib/validation/common";
import { errorResponse } from "@/server/http";
import { getTenant } from "@/server/session";
import { signedPdfLink } from "@/server/services/assinaai.service";

export const dynamic = "force-dynamic";

/** Abre o PDF assinado: pede um link novo ao Assina AI (vale 90 min) e redireciona. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const { id } = await params;
    const url = await signedPdfLink(tenant.ctx, uuidSchema.parse(id));
    return NextResponse.redirect(url, 302);
  } catch (err) {
    return errorResponse(err);
  }
}
