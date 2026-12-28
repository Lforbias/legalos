import { createHash } from "node:crypto";
import { logger } from "@/lib/logging/logger";
import type { EprocNoticeRow } from "@/lib/robots/eproc/notices";
import { formatCnj, isValidCnj } from "@/lib/validation/br-documents";
import type { TenantContext } from "@/server/context";
import { ingestCommunication } from "@/server/judicial/communication-ingest";
import { sanitizeError } from "@/server/job-runs";

/** "05/12/2026 14:30" ou "05/12/2026" → "2026-12-05". */
const brYmd = (v: string | null) => {
  const m = v?.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

/**
 * Caixa única: cada linha da lista "Citações/Intimações" do eproc vira um item da Central Judicial (ao lado do PJe e
 * do DJEN). Idempotente por tribunal + processo + evento + data. Nunca abre a intimação (não registra ciência).
 */
export async function inboxEprocNotices(args: { ctx: TenantContext; target: string; courtCode: string; rows: EprocNoticeRow[] }): Promise<number> {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  let created = 0;
  for (const r of args.rows) {
    const digits = r.processNumber.replace(/\D/g, "");
    if (digits.length !== 20) continue;
    const cnj = isValidCnj(digits) ? formatCnj(digits) : null;
    const fingerprint = createHash("sha256").update(`${r.event ?? ""}|${r.eventDate ?? ""}`).digest("hex").slice(0, 16);
    const content = [
      r.event ? `Evento: ${r.event}` : null,
      r.eventDate ? `Data: ${r.eventDate}.` : null,
      r.deadline ? `Prazo: ${r.deadline}.` : null,
      "O LegalOS só leu a lista de citações/intimações; não abriu a intimação, para não contar como ciência. Abra no eproc quando for atuar.",
    ].filter(Boolean).join("\n");
    try {
      const out = await ingestCommunication(args.ctx, {
        origin: "PRIVATE_COMMUNICATION", sourceSystem: "eproc", officialId: `${args.target}:${digits}:${fingerprint}`, courtCode: args.courtCode, cnj, kind: "INTIMACAO",
        title: `Intimação no eproc ${args.courtCode}${cnj ? ` — ${cnj}` : ""}`, content, publishedOn: brYmd(r.eventDate),
        orgao: null, classe: null, link: null, cancelled: false, rawHash: createHash("sha256").update(JSON.stringify(r)).digest("hex"),
      }, { receivedOn: today, header: `Intimação no eproc ${args.courtCode} (lista "Citações/Intimações" do advogado), capturada pelo robô.\n\n` });
      if (out.outcome === "CREATED") created++;
    } catch (error) {
      logger.warn("eproc.notice_inbox_failed", { target: args.target, error: sanitizeError(error) });
    }
  }
  return created;
}
