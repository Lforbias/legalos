import { ValidationError } from "@/lib/permissions/check";
import { HISTORY_CSV_MAX_BYTES } from "@/lib/whatsapp/history-csv-template";
import { errorResponse, isSameOrigin } from "@/server/http";
import { guruAssignees } from "@/server/services/guru-assignees.service";
import { getTenant } from "@/server/session";

export const runtime = "nodejs";
export const maxDuration = 300;

const TOO_BIG = "Selecione um CSV de até 10 MB.";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Origem não permitida." }, { status: 403 });
  const tenant = await getTenant();
  if (!tenant) return Response.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
  try {
    if (Number(request.headers.get("content-length")) > HISTORY_CSV_MAX_BYTES + 100_000) throw new ValidationError(TOO_BIG);
    const form = await request.formData();
    const file = form.get("arquivo");
    if (!(file instanceof File) || file.size > HISTORY_CSV_MAX_BYTES) throw new ValidationError(TOO_BIG);
    let map: Record<string, string> = {};
    try {
      const raw: unknown = JSON.parse(String(form.get("nomes") ?? "{}"));
      if (raw && typeof raw === "object") map = Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
    } catch {
      throw new ValidationError("Escolha de nomes inválida.");
    }
    const report = await guruAssignees(tenant.ctx, { csv: await file.text(), map, apply: form.get("modo") === "importar" });
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
