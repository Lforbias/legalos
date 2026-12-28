import { db } from "@/lib/db/client";
import { assertCan, type TenantContext } from "@/server/context";
import { caseVisibility } from "./case.service";

/**
 * Dinheiro a receber previsto pelos andamentos: cada contrato de êxito ligado a um processo ganha um "estágio" pelo
 * que aconteceu no tribunal (sentença favorável, trânsito, acordo, alvará) e uma probabilidade. Alvará expedido com o
 * contrato ainda não cobrado vira alerta. É estimativa: base estimada do contrato ou valor da causa.
 */

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export type ForecastStage = "alvara" | "acordo" | "transito" | "sentenca_favoravel" | "sentenca_desfavoravel" | "sem_marco";
const STAGE: Record<ForecastStage, { label: string; probability: number; horizon: string }> = {
  alvara: { label: "Alvará / valor liberado", probability: 0.95, horizon: "este mês" },
  acordo: { label: "Acordo homologado", probability: 0.85, horizon: "próximos 2 meses" },
  transito: { label: "Trânsito em julgado favorável", probability: 0.7, horizon: "próximos 6 meses" },
  sentenca_favoravel: { label: "Sentença favorável (cabe recurso)", probability: 0.45, horizon: "próximos 12 meses" },
  sentenca_desfavoravel: { label: "Sentença desfavorável", probability: 0.1, horizon: "incerto" },
  sem_marco: { label: "Sem decisão ainda", probability: 0, horizon: "—" },
};

/** Lê o andamento como resultado para o NOSSO cliente (autor: procedente é bom; réu: improcedente é bom). */
export function stageOf(events: { title: string; description: string | null }[], ourSide: "PLAINTIFF" | "DEFENDANT" | null): ForecastStage {
  const texts = events.map((e) => norm(`${e.title} ${e.description ?? ""}`));
  if (texts.some((t) => /alvara|levantamento|transferencia de valores|liberacao de valores/.test(t))) return "alvara";
  if (texts.some((t) => /homologad[oa]? (o |a )?acordo|homologacao de acordo/.test(t))) return "acordo";
  const sentence = texts.find((t) => /(julgad[oa]|julgo) (parcialmente )?(procedente|improcedente)|(procedente|improcedente) (o |os )?pedido/.test(t));
  const favorable = sentence ? (/improcedente/.test(sentence) ? ourSide === "DEFENDANT" : ourSide !== "DEFENDANT") : null;
  if (texts.some((t) => /transit(o|ado) em julgado/.test(t)) && favorable !== false) return "transito";
  if (favorable === true) return "sentenca_favoravel";
  if (favorable === false) return "sentenca_desfavoravel";
  return "sem_marco";
}

export async function feeForecast(ctx: TenantContext, now: Date = new Date()) {
  assertCan(ctx, "finance:read");
  const contracts = await db.feeContract.findMany({ where: { organizationId: ctx.organizationId, status: "ACTIVE", caseId: { not: null } }, select: { id: true, title: true, caseId: true, clientId: true, percent: true, fixedAmount: true, expectedBase: true } });
  if (!contracts.length) return { rows: [], totals: { weighted: 0, thisMonth: 0, pipeline: 0 }, alerts: [] };
  const caseIds = [...new Set(contracts.map((c) => c.caseId!))];
  const [cases, events, clients] = await Promise.all([
    db.case.findMany({ where: { AND: [{ id: { in: caseIds }, organizationId: ctx.organizationId, deletedAt: null }, caseVisibility(ctx)] }, select: { id: true, title: true, number: true, claimValue: true, parties: { where: { isOurClient: true }, select: { role: true }, take: 1 } } }),
    db.caseEvent.findMany({ where: { organizationId: ctx.organizationId, caseId: { in: caseIds }, kind: "COURT_MOVEMENT" }, orderBy: { occurredAt: "desc" }, take: 5000, select: { caseId: true, title: true, description: true, occurredAt: true } }),
    db.client.findMany({ where: { id: { in: [...new Set(contracts.map((c) => c.clientId))] }, organizationId: ctx.organizationId }, select: { id: true, name: true } }),
  ]);
  const cm = new Map(cases.map((c) => [c.id, c]));
  const clm = new Map(clients.map((c) => [c.id, c.name]));
  const evBy = new Map<string, typeof events>();
  for (const e of events) evBy.set(e.caseId, [...(evBy.get(e.caseId) ?? []), e]);
  const alertCut = now.getTime() - 90 * 86_400_000;
  const rows = contracts.filter((k) => cm.has(k.caseId!)).map((k) => {
    const c = cm.get(k.caseId!)!;
    const evs = evBy.get(c.id) ?? [];
    const side = (c.parties[0]?.role as "PLAINTIFF" | "DEFENDANT" | undefined) ?? null;
    const stage = stageOf(evs, side === "PLAINTIFF" || side === "DEFENDANT" ? side : null);
    const base = k.expectedBase ? Number(k.expectedBase) : c.claimValue ? Number(c.claimValue) : null;
    const fee = k.fixedAmount ? Number(k.fixedAmount) : k.percent && base ? (Number(k.percent) / 100) * base : null;
    const st = STAGE[stage];
    const alvara = stage === "alvara" ? evs.find((e) => /alvara|levantamento|liberacao de valores|transferencia de valores/.test(norm(e.title))) : undefined;
    return {
      contractId: k.id, title: k.title, client: clm.get(k.clientId) ?? "—", caseId: c.id, caseLabel: c.number ?? c.title,
      stage, stageLabel: st.label, probability: st.probability, horizon: st.horizon,
      fee, weighted: fee !== null ? fee * st.probability : null, baseSource: k.expectedBase ? "base do contrato" : c.claimValue ? "valor da causa" : null,
      alvaraAt: alvara && alvara.occurredAt.getTime() >= alertCut ? alvara.occurredAt.toISOString() : null,
    };
  }).sort((a, b) => b.probability - a.probability || (b.fee ?? 0) - (a.fee ?? 0));
  return {
    rows,
    totals: {
      weighted: rows.reduce((n, r) => n + (r.weighted ?? 0), 0),
      thisMonth: rows.filter((r) => r.stage === "alvara").reduce((n, r) => n + (r.fee ?? 0), 0),
      pipeline: rows.filter((r) => r.stage !== "sentenca_desfavoravel").reduce((n, r) => n + (r.fee ?? 0), 0),
    },
    alerts: rows.filter((r) => r.alvaraAt).map((r) => ({ contractId: r.contractId, caseId: r.caseId, caseLabel: r.caseLabel, client: r.client, at: r.alvaraAt!, fee: r.fee })),
  };
}
