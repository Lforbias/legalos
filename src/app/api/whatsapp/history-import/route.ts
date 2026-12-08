import { ValidationError } from "@/lib/permissions/check";
import { HISTORY_CSV_MAX_BYTES } from "@/lib/whatsapp/history-csv-template";
import { errorResponse, isSameOrigin } from "@/server/http";
import { importHistoryCsv } from "@/server/services/whatsapp-history-import.service";
import { getTenant } from "@/server/session";

export const runtime = "nodejs";
export const maxDuration = 300;

const TOO_BIG = "Selecione um CSV de até 10 MB.";

/** Lê o corpo (CSV cru) com limite de tamanho, sem confiar no Content-Length. Aceita UTF-8 e, se não for, Windows-1252 (Excel antigo). */
async function readCsv(request: Request): Promise<string> {
  if (!request.body || Number(request.headers.get("content-length")) > HISTORY_CSV_MAX_BYTES) throw new ValidationError(TOO_BIG);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > HISTORY_CSV_MAX_BYTES) {
        await reader.cancel();
        throw new ValidationError(TOO_BIG);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, size);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Origem não permitida." }, { status: 403 });
  const tenant = await getTenant();
  if (!tenant) return Response.json({ error: "Sessão inválida ou expirada." }, { status: 401 });
  const url = new URL(request.url);
  const mode = url.searchParams.get("modo");
  const accountId = url.searchParams.get("conta") ?? "";
  if (mode !== "simular" && mode !== "importar") return Response.json({ error: "Modo de importação inválido." }, { status: 400 });
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return Response.json({ error: "Escolha o número do WhatsApp." }, { status: 400 });
  try {
    const csv = await readCsv(request);
    const report = await importHistoryCsv(tenant.ctx, { accountId, csv, dryRun: mode === "simular" });
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
