import { auditArchive } from "@/server/services/platform-wave12.service";
import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/server/http";
import { getRequestMeta, getSession } from "@/server/session";
import { exportAudit, exportOffices } from "@/server/services/platform-tools.service";
import { resolvePlatformContext } from "@/server/services/platform.service";

export const dynamic = "force-dynamic";

/** Planilhas do painel da plataforma. Quem não é super-admin com 2FA recebe 404. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ tipo: string }> }) {
  try {
    const session = await getSession();
    const pc = session ? await resolvePlatformContext(session.user.id, await getRequestMeta()) : null;
    const { tipo } = await params;
    if (!pc || (tipo !== "escritorios" && tipo !== "auditoria" && tipo !== "arquivo")) return NextResponse.json({ error: "Não encontrado." }, { status: 404 });
    const q = req.nextUrl.searchParams;
    if (tipo === "arquivo") {
      const month = q.get("mes") ?? "";
      return new NextResponse(new Uint8Array(await auditArchive(pc, month)), { headers: { "Content-Type": "application/gzip", "Content-Disposition": `attachment; filename="auditoria-${month.replace(/[^0-9-]/g, "")}.jsonl.gz"`, "Cache-Control": "no-store" } });
    }
    const body = tipo === "escritorios" ? await exportOffices(pc) : await exportAudit(pc, q.get("de") ?? "", q.get("ate") ?? "");
    return new NextResponse(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${tipo}.csv"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
