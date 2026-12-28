import type { NormalizedCommunication } from "@/lib/judicial/contracts";
import { sourceKeyOf } from "@/lib/judicial/communication";
import { db } from "@/lib/db/client";
import { parseExpedienteText } from "@/lib/judicial/notice-clock";
import { contentHash } from "@/lib/notices/parse";
import { assertCan, type TenantContext } from "@/server/context";
import { isUniqueViolation } from "@/server/services/db-errors";
import { createNotice, type CaptureMeta } from "@/server/services/notice.service";

export type IngestOutcome = { outcome: "CREATED"; noticeId: string; duplicateContent: boolean; autoLinked: boolean } | { outcome: "KNOWN"; noticeId: string | null };

export type IngestOptions = {
  /** Dia em que o escritório recebeu (YYYY-MM-DD, no fuso do escritório). */
  receivedOn: string;
  /** Texto que identifica quem capturou (ex.: "OAB BA 12345"), usado no cabeçalho do conteúdo. */
  header: string;
  professionalId?: string | null;
  syncRunId?: string | null;
  capturedAt?: Date;
  evidence?: Record<string, unknown>;
  /** Estoque antigo (primeira leitura): grava sem webhook nem fluxo. */
  quiet?: boolean;
};

/** A fonte trouxe ciência ou prazo que o registro ainda não tinha (sem perder a ciência já anotada). */
export function hasNewClockInfo(before: string, after: string): boolean {
  const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter((l) => /^(Ci[eê]ncia registrada em|Prazo)/i.test(l));
  if (parseExpedienteText(before).cienciaEm && !parseExpedienteText(after).cienciaEm) return false;
  const old = lines(before);
  return lines(after).some((l) => !old.includes(l));
}

/**
 * Porta única de entrada de comunicações capturadas automaticamente.
 *  - Idempotente por fonte + identificador oficial (chave `djen:<id>` etc.): reprocessar a mesma janela nunca duplica.
 *  - NÃO funde comunicações juridicamente distintas: publicação do DJEN e intimação privada têm chaves e origens diferentes.
 *  - Nunca dispara ciência/leitura oficial: apenas grava o que a fonte entregou.
 */
export async function ingestCommunication(ctx: TenantContext, c: NormalizedCommunication, o: IngestOptions): Promise<IngestOutcome> {
  const externalKey = sourceKeyOf(c.sourceSystem, c.officialId);
  const known = await db.courtNotice.findFirst({ where: { organizationId: ctx.organizationId, externalKey }, select: { id: true, content: true } });
  const content = (o.header + c.content).slice(0, 50_000);
  // No PJe e no eproc cada intimação tem identificador próprio: textos iguais de intimações diferentes não são repetição.
  const dedupeText = `${c.sourceSystem === "pje" || c.sourceSystem === "eproc" ? `${c.officialId}\n` : ""}${c.content}`.slice(0, 50_000);
  if (known) {
    if (c.origin === "PRIVATE_COMMUNICATION" && hasNewClockInfo(known.content, content)) {
      assertCan(ctx, "cases:write");
      await db.$transaction([
        db.courtNotice.update({ where: { id: known.id }, data: { content: content.trim(), contentHash: contentHash(dedupeText) } }),
        db.noticeEvent.create({ data: { organizationId: ctx.organizationId, noticeId: known.id, kind: "EVIDENCE", runId: o.syncRunId ?? null, data: { updated: "ciencia_prazo", rawHash: c.rawHash } } }),
      ]);
    }
    return { outcome: "KNOWN", noticeId: known.id };
  }
  const capture: CaptureMeta = { originKind: c.origin, sourceSystem: c.sourceSystem, officialId: c.officialId, courtCode: c.courtCode, professionalId: o.professionalId ?? null, capturedAt: o.capturedAt ?? new Date(), syncRunId: o.syncRunId ?? null, evidence: { rawHash: c.rawHash, ...(o.evidence ?? {}) } };
  try {
    const created = await createNotice(
      ctx,
      {
        source: "MANUAL",
        kind: c.kind,
        title: c.title,
        content,
        caseNumber: c.cnj ?? "",
        court: (c.courtCode ?? c.sourceSystem.toUpperCase()).slice(0, 120),
        publishedAt: c.publishedOn ?? "",
        receivedAt: o.receivedOn,
        caseId: "",
      },
      { source: "IMPORTED", externalKey, capture, dedupeText, quiet: o.quiet },
    );
    return { outcome: "CREATED", noticeId: created.id, duplicateContent: created.duplicate, autoLinked: created.autoLinked };
  } catch (e) {
    if (isUniqueViolation(e)) return { outcome: "KNOWN", noticeId: null };
    throw e;
  }
}
