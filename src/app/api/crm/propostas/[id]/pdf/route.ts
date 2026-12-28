import { NextResponse, type NextRequest } from "next/server";
import { renderPreviewPdf } from "@/lib/templates/pdf";
import { uuidSchema } from "@/lib/validation/common";
import { proposalText } from "@/modules/crm/proposal-text";
import { errorResponse } from "@/server/http";
import { getProposal } from "@/server/services/crm.service";
import { getTenant } from "@/server/session";

export const dynamic = "force-dynamic";

/** PDF da proposta, em qualquer situação. Sempre como anexo. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const tenant = await getTenant();
    if (!tenant) return NextResponse.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
    const parsed = uuidSchema.safeParse((await params).id);
    if (!parsed.success) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
    const p = await getProposal(tenant.ctx, parsed.data);
    const bytes = await renderPreviewPdf(proposalText(p, p.lead.name), p.title, null, { final: true });
    const name = `Proposta - ${p.lead.name}.pdf`;
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
