import JSZip from "jszip";
import { errorResponse } from "@/server/http";
import { getTenant } from "@/server/session";
import { accountantPackage } from "@/server/services/ledger.service";
import { audit } from "@/server/services/audit.service";
import { ValidationError } from "@/lib/permissions/check";

export const runtime = "nodejs";

/** Pacote do contador do mês (ZIP de CSVs: diário, balancete, DRE e títulos em aberto). GET /api/financeiro/pacote-contador?mes=AAAA-MM */
export async function GET(request: Request) {
  const tenant = await getTenant();
  if (!tenant) return Response.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
  try {
    const mes = new URL(request.url).searchParams.get("mes") ?? "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new ValidationError("Informe o mês no formato AAAA-MM.");
    const pkg = await accountantPackage(tenant.ctx, mes);
    const zip = new JSZip();
    for (const [name, content] of Object.entries(pkg.files)) zip.file(name, content);
    zip.file("LEIA-ME.txt", `Pacote do contador — ${mes.slice(5)}/${mes.slice(0, 4)}\nSituação do mês: ${pkg.status === "CLOSED" ? "FECHADO" : "ABERTO (números podem mudar)"}\nArquivos CSV separados por ponto e vírgula, valores com vírgula decimal.\n`);
    const body = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    await audit({ action: "ledger.accountant_package", organizationId: tenant.ctx.organizationId, userId: tenant.ctx.userId, resourceType: "accounting_period", resourceId: mes, meta: tenant.ctx.meta });
    return new Response(Buffer.from(body), { headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="pacote-contador-${mes}.zip"`, "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
