import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import { EVOLUTION_EPROC_SYSTEM } from "@/lib/evolution-judicial-login";
import { sourceKeyOf } from "@/lib/judicial/communication";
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

const hash16 = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 16);

/** O "resto da linha" gravado com a intimação (undefined = registro antigo, de antes desse dado). */
async function storedExtra(organizationId: string, noticeId: string): Promise<string | undefined> {
  const events = await db.noticeEvent.findMany({ where: { organizationId, noticeId, kind: { in: ["CAPTURED", "EVIDENCE"] } }, select: { data: true } });
  return events.map((e) => (e.data as { extra?: unknown } | null)?.extra).find((v): v is string => typeof v === "string");
}

/**
 * Identidade estável da linha, sem depender de quais outras linhas vieram junto. A chave base (processo + evento + data)
 * é de quem tem o mesmo "resto da linha"; uma segunda intimação com os mesmos processo, evento e data ganha a chave com
 * sufixo. Registro antigo sem esse dado é adotado pela primeira linha que aparecer (e só por ela).
 */
async function officialIdFor(organizationId: string, target: string, digits: string, r: EprocNoticeRow): Promise<string> {
  const extra = r.extra ?? "";
  const key = `${r.event ?? ""}|${r.eventDate ?? ""}`;
  const base = `${target}:${digits}:${hash16(key)}`;
  const suffixed = `${target}:${digits}:${hash16(`${key}|${extra}`)}`;
  const find = (officialId: string) => db.courtNotice.findFirst({ where: { organizationId, externalKey: sourceKeyOf("eproc", officialId) }, select: { id: true } });
  if (await find(suffixed)) return suffixed;
  const known = await find(base);
  if (!known) return base;
  const stored = await storedExtra(organizationId, known.id);
  if (stored === undefined) {
    await db.noticeEvent.create({ data: { organizationId, noticeId: known.id, kind: "EVIDENCE", data: { extra } } });
    return base;
  }
  return stored === extra ? base : suffixed;
}

/**
 * Caixa única: cada linha da lista "Citações/Intimações" do eproc vira um item da Central Judicial (ao lado do PJe e
 * do DJEN). Idempotente por tribunal + processo + evento + data. Nunca abre a intimação (não registra ciência).
 * Se alguma linha não puder ser gravada, as demais entram e a função lança erro: a rodada não vale como sucesso.
 */
export async function inboxEprocNotices(args: { ctx: TenantContext; target: string; courtCode: string; rows: EprocNoticeRow[] }): Promise<number> {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  let created = 0;
  let failed = 0;
  // Primeira leitura completa deste acesso: a lista traz o estoque antigo, que entra sem webhook nem fluxo.
  const access = await db.portalAccess.findFirst({ where: { organizationId: args.ctx.organizationId, userId: args.ctx.userId, system: EVOLUTION_EPROC_SYSTEM, target: args.target }, select: { lastNoticesAt: true } });
  const firstRead = Boolean(access) && !access!.lastNoticesAt;
  const recent = new Date(Date.now() - 3 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  for (const r of args.rows) {
    const digits = r.processNumber.replace(/\D/g, "");
    if (digits.length !== 20) continue;
    const cnj = isValidCnj(digits) ? formatCnj(digits) : null;
    const content = [
      // o número entra no texto para a busca de duplicatas não juntar intimações iguais de processos diferentes
      `Processo: ${cnj ?? digits}`,
      r.event ? `Evento: ${r.event}` : null,
      r.eventDate ? `Data: ${r.eventDate}.` : null,
      r.deadline ? `Prazo: ${r.deadline}.` : null,
      "O LegalOS só leu a lista de citações/intimações; não abriu a intimação, para não contar como ciência. Abra no eproc quando for atuar.",
    ].filter(Boolean).join("\n");
    try {
      const officialId = await officialIdFor(args.ctx.organizationId, args.target, digits, r);
      const publishedOn = brYmd(r.eventDate);
      const out = await ingestCommunication(args.ctx, {
        origin: "PRIVATE_COMMUNICATION", sourceSystem: "eproc", officialId, courtCode: args.courtCode, cnj, kind: "INTIMACAO",
        title: `Intimação no eproc ${args.courtCode}${cnj ? ` — ${cnj}` : ""}`, content, publishedOn,
        orgao: null, classe: null, link: null, cancelled: false, rawHash: createHash("sha256").update(JSON.stringify(r)).digest("hex"),
      }, { receivedOn: today, header: `Intimação no eproc ${args.courtCode} (lista "Citações/Intimações" do advogado), capturada pelo robô.\n\n`, evidence: { extra: r.extra ?? "" }, quiet: firstRead && (!publishedOn || publishedOn < recent) });
      if (out.outcome === "CREATED") created++;
    } catch (error) {
      failed++;
      logger.warn("eproc.notice_inbox_failed", { target: args.target, error: sanitizeError(error) });
    }
  }
  if (failed) throw new Error(`${failed} de ${args.rows.length} intimação(ões) do eproc não puderam ser registradas (${created} nova(s) entraram).`);
  return created;
}
