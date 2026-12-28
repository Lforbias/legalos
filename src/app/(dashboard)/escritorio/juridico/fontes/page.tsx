import { Globe } from "lucide-react";
import { DEPARTMENTS } from "@/config/evolution-navigation";
import { DepartmentHeader } from "@/components/evolution/department-header";
import { EmptyState } from "@/components/evolution/empty-state";
import { TabsNav } from "@/components/ui/tabs-nav";
import { CourtCatalogList } from "@/modules/court-catalog/court-catalog-ui";
import { ConnectionPanel } from "@/modules/court-catalog/connection-panel";
import { LinkagePanel } from "@/modules/court-catalog/linkage-panel";
import { SituationBanner, SourcesAttention, SourcesScoreboard, sourcesNumbers } from "@/modules/court-catalog/sources-overview";
import { SetupSteps, setupSteps } from "@/modules/court-catalog/setup-steps";
import { evolutionJudicialLoginEnabled } from "@/lib/evolution-judicial-login";
import { listUsableCertificates } from "@/server/services/certificate.service";
import { mfaStatus } from "@/server/services/mfa.service";
import { getMyPjeIdentity } from "@/server/services/portal-access.service";
import { coverageOverview, linkageOverview } from "@/server/services/court-linkage.service";
import { can } from "@/server/context";
import { listCourtCatalog, getCourtCatalogSummary } from "@/server/services/court-catalog.service";
import { requireTenant } from "@/server/session";
import type { Metadata } from "next";

const BASE = "/escritorio/juridico/fontes";
const TABS = ["geral", "tribunais", "acessos", "catalogo"] as const;
type Tab = (typeof TABS)[number];

export const metadata: Metadata = { title: "Fontes e conexões" };

export default async function FontesPage({ searchParams }: { searchParams: Promise<{ aba?: string; tribunal?: string; editar?: string }> }) {
  const { ctx } = await requireTenant();
  const dept = DEPARTMENTS.juridico;
  const description = "Onde o LegalOS busca os seus processos e se cada fonte está funcionando.";

  if (!can(ctx, "integrations:manage")) {
    return (
      <>
        <DepartmentHeader icon={Globe} color={dept.color} title="Fontes e conexões" description={description} />
        <EmptyState icon={Globe} title="Sem acesso a integrações" description="Seu perfil não tem permissão para gerenciar integrações e conexões com tribunais." />
      </>
    );
  }

  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.aba ?? "") ? (sp.aba as Tab) : "geral";
  const enabled = evolutionJudicialLoginEnabled(ctx.organizationId);
  const [linkage, coverage, identity, certificates, mfa] = await Promise.all([
    linkageOverview(ctx),
    coverageOverview(ctx),
    // com a ligação direta desligada os dois são recusados: a tela mostra os passos bloqueados
    enabled ? getMyPjeIdentity(ctx, "evolution") : null,
    enabled ? listUsableCertificates(ctx, "portal") : [],
    mfaStatus(ctx.userId),
  ]);
  const env = { enabled, hasPjeIdentity: Boolean(identity?.exists), hasDjen: coverage.djenMonitors > 0, uncovered: coverage.uncoveredByCourt };
  const n = sourcesNumbers(linkage, env);
  const accesses = linkage.courts.flatMap((c) => c.accesses).filter((a) => a.system !== "esaj");
  const steps = setupSteps({
    djenMonitors: coverage.djenMonitors,
    mfa: mfa.enabled,
    certificate: certificates.length > 0,
    enabled,
    toConnect: linkage.courts.filter((c) => c.cases && (c.automation === "acervo" || c.automation === "eproc") && !c.accesses.some((a) => a.enabled && a.system !== "esaj")).map((c) => c.court),
    connected: accesses.some((a) => a.enabled),
    fetched: linkage.totals.synced > 0 || accesses.some((a) => a.lastSyncAt),
  });
  const catalog = tab === "catalogo" ? await Promise.all([listCourtCatalog(ctx), getCourtCatalogSummary()]) : null;

  return (
    <>
      <DepartmentHeader icon={Globe} color={dept.color} title="Fontes e conexões" description={description} />
      <TabsNav
        base={BASE}
        current={tab}
        compactOnMobile
        tabs={[
          { key: "geral", label: "Início" },
          { key: "tribunais", label: "Meus tribunais", count: n.problems.length || undefined },
          { key: "acessos", label: "Certificado e autenticador" },
          { key: "catalogo", label: "Todos os tribunais" },
        ]}
      />
      {tab === "geral" ? (
        <div className="space-y-6">
          <SituationBanner linkage={linkage} coverage={coverage} env={env} steps={steps} />
          <SetupSteps steps={steps} />
          <SourcesScoreboard linkage={linkage} coverage={coverage} env={env} />
          <SourcesAttention linkage={linkage} coverage={coverage} env={env} timezone={ctx.timezone} />
        </div>
      ) : null}
      {tab === "tribunais" ? <LinkagePanel data={linkage} env={env} timezone={ctx.timezone} /> : null}
      {tab === "acessos" ? <ConnectionPanel key={`${sp.tribunal ?? ""}|${sp.editar ?? ""}`} timezone={ctx.timezone} court={sp.tribunal} edit={sp.editar} certificateIds={certificates.map((c) => c.id).join()} /> : null}
      {catalog ? (
        <>
          <p className="mb-4 text-xs text-muted">O LegalOS atende o tribunal que você procura? Busque pela sigla, nome ou UF.</p>
          <CourtCatalogList courts={catalog[0]} summary={catalog[1]} timezone={ctx.timezone} />
        </>
      ) : null}
    </>
  );
}
