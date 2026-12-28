import { db } from "@/lib/db/client";
import { ValidationError, NotFoundError } from "@/lib/permissions/check";
import { assertCan, type TenantContext } from "@/server/context";
import { assertCaseVisible, logCaseEvent } from "./case.service";
import { audit } from "./audit.service";

/** Liga/desliga o "vinculado ao tribunal": desligado, os robôs não buscam andamentos (as intimações continuam chegando). */
export async function setCourtMonitoring(ctx: TenantContext, caseId: string, on: boolean) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  await db.$transaction(async (tx) => {
    const r = await tx.case.updateMany({ where: { id: caseId, organizationId: ctx.organizationId, deletedAt: null, courtMonitoring: !on }, data: { courtMonitoring: on } });
    if (r.count !== 1) return;
    await logCaseEvent(tx, ctx, caseId, { source: "INTERNAL", kind: "STATUS_CHANGE", title: on ? "Processo vinculado ao tribunal: andamentos voltam a ser buscados" : "Processo desvinculado do tribunal: andamentos deixam de ser buscados" });
    await audit({ action: on ? "case.court_monitoring_on" : "case.court_monitoring_off", organizationId: ctx.organizationId, userId: ctx.userId, resourceType: "case", resourceId: caseId, meta: ctx.meta }, tx);
  });
}

/** Normaliza etiquetas: minúsculas não, só aparo; sem repetidas; até 8 de até 30 caracteres. */
export function cleanTags(raw: string[]): string[] {
  const out: string[] = [];
  for (const t of raw) {
    const v = t.replace(/\s+/g, " ").trim().slice(0, 30);
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  if (out.length > 8) throw new ValidationError("Use no máximo 8 etiquetas por andamento.");
  return out;
}

/** Etiquetas de um andamento da linha do tempo (qualquer origem). */
export async function setCaseEventTags(ctx: TenantContext, caseId: string, eventId: string, tags: string[]) {
  assertCan(ctx, "cases:write");
  await assertCaseVisible(ctx, caseId);
  const clean = cleanTags(tags);
  const r = await db.caseEvent.updateMany({ where: { id: eventId, caseId, organizationId: ctx.organizationId }, data: { tags: clean } });
  if (r.count !== 1) throw new NotFoundError("Andamento não encontrado.");
  return clean;
}

/** Data do último andamento vindo do tribunal, por processo (coluna "Últ. do tribunal" da lista). */
export async function lastCourtMovements(ctx: TenantContext, caseIds: string[]): Promise<Map<string, Date>> {
  if (!caseIds.length) return new Map();
  const rows = await db.caseEvent.groupBy({ by: ["caseId"], where: { organizationId: ctx.organizationId, caseId: { in: caseIds }, source: "IMPORTED" }, _max: { occurredAt: true } });
  return new Map(rows.flatMap((r) => (r._max.occurredAt ? [[r.caseId, r._max.occurredAt] as const] : [])));
}

export const INSTANCE_ORDER = ["2ª instância", "1ª instância", "Tribunais superiores", "Instância não informada", "Registros do escritório"] as const;
export type InstanceLabel = (typeof INSTANCE_ORDER)[number];
const SUPERIOR = /^(STJ|STF|TST|TSE|STM)$/i;

const fromDegree = (degree: string | null | undefined): InstanceLabel | null => {
  if (!degree) return null;
  if (/^\s*2/.test(degree)) return "2ª instância";
  if (/^\s*1/.test(degree)) return "1ª instância";
  return null;
};

/**
 * Instância de cada andamento, para agrupar a linha do tempo como no Astrea. Usa o grau do acesso (trt2-2g, tjsp-1g) ou o
 * grau gravado pelo robô na sincronização; registros do escritório ficam num grupo próprio.
 */
export async function instancesForEvents(ctx: TenantContext, caseId: string, events: { id: string; source: string; externalKey: string | null }[]) {
  const syncs = await db.courtSync.findMany({ where: { organizationId: ctx.organizationId, caseId }, select: { source: true, processMetadata: true } });
  const degreesBySource = new Map<string, Set<InstanceLabel>>();
  for (const s of syncs) {
    const meta = s.processMetadata as { court?: { degree?: string | null; tribunal?: string } } | null;
    const label = SUPERIOR.test(meta?.court?.tribunal ?? s.source) ? "Tribunais superiores" : fromDegree(meta?.court?.degree);
    if (!label) continue;
    degreesBySource.set(s.source, (degreesBySource.get(s.source) ?? new Set()).add(label));
  }
  const out = new Map<string, InstanceLabel>();
  for (const e of events) {
    if (e.source !== "IMPORTED") { out.set(e.id, "Registros do escritório"); continue; }
    const key = e.externalKey ?? "";
    const grau = /-(1|2)g(?::|$)/.exec(key);
    if (grau) { out.set(e.id, grau[1] === "2" ? "2ª instância" : "1ª instância"); continue; }
    const [prefix, tribunal, system] = key.split(":");
    if (prefix === "court" && tribunal) {
      const source = `${tribunal}:${system}`;
      if (SUPERIOR.test(source)) { out.set(e.id, "Tribunais superiores"); continue; }
      const set = degreesBySource.get(source) ?? degreesBySource.get(tribunal);
      if (set && set.size === 1) { out.set(e.id, [...set][0]!); continue; }
    }
    out.set(e.id, "Instância não informada");
  }
  return out;
}
