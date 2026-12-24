import { db } from "@/lib/db/client";
import {
  COURT_CATALOG,
  REGIONAL_CONNECTOR_COURTS,
  BRANCH_LABEL,
  ENGINE_LABEL,
  INTEGRATION_STATUS_LABEL,
  type CourtBranch,
  type CourtEntry,
  type CourtDegree,
  type IntegrationStatus,
} from "@/lib/judicial/court-catalog";
import { EPROC_CASE_SYNC_COURTS } from "@/lib/robots/eproc/targets";
import { isKzTarget } from "@/lib/robots/pje/kz-api";
import { deriveConnection, type AuthorizationState, type DerivedConnection } from "@/lib/judicial/connection-state";
import { CONNECTORS } from "@/lib/judicial/catalog";
import { MONITORING_CAPABILITIES, type Capability, type EvidenceEnvironment } from "@/lib/judicial/contracts";
import type { EvidenceRow } from "@/lib/judicial/evidence";
import { assertCan, type TenantContext } from "@/server/context";
import { getEprocPortalTarget } from "@/lib/robots/eproc/targets";

export type CourtCatalogView = {
  code: string;
  name: string;
  branch: CourtBranch;
  branchLabel: string;
  ufs: string[];
  degrees: CourtDegree[];
  engineLabel: string | null;
  engineSource: string | null;
  integrationStatus: IntegrationStatus;
  integrationStatusLabel: string;
  portalUrl: string | null;
  verifiedAt: string | null;
  verifiedSource: string | null;
  connection: DerivedConnection | null;
  hasPortalAccess: boolean;
};

export type CourtCatalogSummary = {
  total: number;
  referenceCount: number;
  byBranch: { branch: CourtBranch; label: string; count: number }[];
  byStatus: { status: IntegrationStatus; label: string; count: number }[];
  byEngine: { engine: string; label: string; count: number }[];
};

function mapEngine(entry: CourtEntry): string | null {
  if (!entry.engine) return null;
  return ENGINE_LABEL[entry.engine] ?? entry.engine;
}

function engineForCourt(courtCode: string): string | null {
  const entry = COURT_CATALOG.find((c) => c.code === courtCode);
  if (!entry?.engine) return null;
  const familyMap: Record<string, string[]> = {
    PJE: ["pje-portal", "pje-mni"],
    EPROC: ["eproc-portal", "eproc-mni"],
    ESAJ: ["esaj-mni", "esaj"],
    PROJUDI: ["projudi-mni", "projudi"],
  };
  return familyMap[entry.engine]?.[0] ?? null;
}

export async function getCourtCatalogSummary(): Promise<CourtCatalogSummary> {
  const branchCounts = new Map<CourtBranch, number>();
  const statusCounts = new Map<IntegrationStatus, number>();
  const engineCounts = new Map<string, number>();
  for (const c of REGIONAL_CONNECTOR_COURTS) {
    branchCounts.set(c.branch, (branchCounts.get(c.branch) ?? 0) + 1);
    statusCounts.set(c.integrationStatus, (statusCounts.get(c.integrationStatus) ?? 0) + 1);
    const eng = c.engine ?? "DESCONHECIDO";
    engineCounts.set(eng, (engineCounts.get(eng) ?? 0) + 1);
  }
  return {
    total: REGIONAL_CONNECTOR_COURTS.length,
    referenceCount: 0,
    byBranch: [...branchCounts.entries()].map(([branch, count]) => ({ branch, label: BRANCH_LABEL[branch], count })),
    byStatus: [...statusCounts.entries()].map(([status, count]) => ({ status, label: INTEGRATION_STATUS_LABEL[status], count })),
    byEngine: [...engineCounts.entries()].map(([engine, count]) => ({ engine, label: ENGINE_LABEL[engine] ?? "Desconhecido", count })),
  };
}

type Access = { system: string; target: string; status: string; enabled: boolean };

/**
 * Estado do tribunal na aba "Catálogo". Vale o sistema que a pessoa de fato ligou (não o motor previsto no catálogo) e o
 * pior caso entre os acessos ligados: com problema em um deles, o tribunal pede ação.
 */
function connectionOf(entry: CourtEntry, all: Access[], evidence: EvidenceRow[], now: Date): DerivedConnection | null {
  const on = all.filter((a) => a.enabled);
  const broken = on.find((a) => a.status === "NEEDS_ACTION" || a.status === "ERROR");
  const connected = on.find((a) => a.status === "CONNECTED" || a.status === "SYNCING");
  const pa = broken ?? connected ?? on[0] ?? null;
  const connectorKey = pa ? (pa.system === "pje" ? "pje-portal" : "eproc-portal") : engineForCourt(entry.code);
  const connector = connectorKey ? CONNECTORS.find((c) => c.key === connectorKey) : null;
  if (!connector) return null;
  // PROJUDI e e-SAJ por MNI não têm endereço nem tela de autorização: não há o que a pessoa autorizar.
  if (connector.key === "projudi-mni" || connector.key === "esaj-mni") return null;

  const portal = connector.accessMethod === "PORTAL_ROBOT";
  const authorization: AuthorizationState = broken ? "REJECTED" : connected ? "GRANTED" : "MISSING";
  const derived = deriveConnection({ connectorKey: connector.key, requiredOps: portal ? ["validateCredentials"] : MONITORING_CAPABILITIES, courtCode: entry.code, authorization: connector.requiresAuthorization ? authorization : "NOT_REQUIRED", evidence, now });
  if (!portal) return derived;

  if (!broken && !connected && pa) return { ...derived, state: "NOT_HOMOLOGATED", reason: "TESTING", headline: "Testando o acesso a este tribunal.", nextAction: null };
  if (broken || !connected) return derived;
  const fetches = pa!.system === "pje" ? isKzTarget(pa!.target) : EPROC_CASE_SYNC_COURTS.has(entry.code);
  return {
    ...derived,
    // o login sozinho não é "operacional": o robô ainda pode não buscar processos neste tribunal
    state: "PARTIAL",
    reason: fetches ? "LOGIN_OK_SYNC" : "LOGIN_ONLY",
    headline: fetches ? "Acesso validado; o robô busca os processos deste tribunal." : "Acesso validado; neste tribunal o robô só confirma o login.",
    nextAction: fetches ? null : "Acompanhe as publicações pelo Diário (DJEN).",
  };
}

export async function listCourtCatalog(ctx: TenantContext, filters?: { branch?: CourtBranch; search?: string }): Promise<CourtCatalogView[]> {
  assertCan(ctx, "integrations:manage");

  let courts = [...REGIONAL_CONNECTOR_COURTS];
  if (filters?.branch) courts = courts.filter((c) => c.branch === filters.branch);
  if (filters?.search) {
    const q = filters.search.toLowerCase();
    courts = courts.filter((c) => c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || c.ufs.some((u) => u.toLowerCase() === q));
  }

  const orgId = ctx.organizationId;
  const [portalAccesses, evidenceRows] = await Promise.all([
    db.portalAccess.findMany({ where: { organizationId: orgId, system: { in: ["pje", "eproc-portal"] } }, orderBy: { updatedAt: "desc" }, select: { system: true, target: true, status: true, enabled: true } }),
    db.connectorEvidence.findMany({
      where: { OR: [{ organizationId: orgId }, { organizationId: null }] },
      orderBy: { checkedAt: "desc" },
      take: 500,
    }),
  ]);

  const accessByCourt = new Map<string, Access[]>();
  for (const pa of portalAccesses) {
    const code = (pa.system === "eproc-portal" ? getEprocPortalTarget(pa.target)?.courtCode : pa.target.split("-")[0])?.toUpperCase();
    if (!code) continue;
    accessByCourt.set(code, [...(accessByCourt.get(code) ?? []), pa]);
  }

  const evidence: EvidenceRow[] = evidenceRows.map((e) => ({
    connectorKey: e.connectorKey,
    courtCode: e.courtCode === "*" ? "*" : e.courtCode.replace(/-(?:1g|2g)$/i, "").toUpperCase(),
    operation: e.operation as Capability,
    accessMethod: e.accessMethod,
    environment: e.environment as EvidenceEnvironment,
    outcome: e.outcome as "PASSED" | "FAILED" | "INCONCLUSIVE",
    reasonCode: e.reasonCode,
    checkedAt: e.checkedAt,
    sourceId: e.sourceId,
  }));

  const now = new Date();
  return courts.map((entry) => {
    const all = accessByCourt.get(entry.code) ?? [];
    const connection = connectionOf(entry, all, evidence, now);
    return {
      code: entry.code,
      name: entry.name,
      branch: entry.branch,
      branchLabel: BRANCH_LABEL[entry.branch],
      ufs: entry.ufs,
      degrees: entry.degrees,
      engineLabel: mapEngine(entry),
      engineSource: entry.engineSource,
      integrationStatus: entry.integrationStatus,
      integrationStatusLabel: INTEGRATION_STATUS_LABEL[entry.integrationStatus],
      portalUrl: entry.portalUrl,
      verifiedAt: entry.verifiedAt,
      verifiedSource: entry.verifiedSource,
      connection,
      hasPortalAccess: all.length > 0,
    };
  });
}
